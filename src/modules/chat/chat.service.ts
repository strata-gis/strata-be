import { randomUUID } from 'node:crypto';
import type { Tier } from '../../generated/prisma/index.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenGisContent } from '../../core/privacy.js';
import { classifyToolCalls, isMutatingTool } from '../../core/tools.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { ChatRepository } from './chat.repository.js';

const CHAT_SYNC_TIERS = new Set<Tier>(['PRO', 'ULTRA', 'ENTERPRISE']);

export interface ChatMessageInput {
  id: string;
  sequence: number;
  role: string;
  source: string;
  model?: string;
  provider?: string;
  agentMode?: string;
  agentRunId?: string;
  requestId?: string;
  tokensIn?: number;
  tokensOut?: number;
  stopReason?: string;
  outcome?: string;
  errorCode?: string;
  latencyMs?: number;
  toolCalls?: Array<{ name: string; toolUseId?: string; outcome?: string; isMutating: boolean }>;
  content?: string;
  contentBlocks?: unknown[];
}

function assertChatSyncTier(tier: Tier): void {
  if (!CHAT_SYNC_TIERS.has(tier)) {
    throw forbidden('Chat message sync requires a Pro plan or higher', 'chat_sync_forbidden');
  }
}

function toMessageResponse(row: {
  externalId: string;
  sequence: number;
  role: string;
  source: string;
  model: string | null;
  provider: string | null;
  agentMode: string | null;
  agentRunId: string | null;
  requestId: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  stopReason: string | null;
  outcome: string | null;
  errorCode: string | null;
  latencyMs: number | null;
  toolCalls: unknown;
  content: string | null;
  contentBlocks: unknown;
  createdAt: Date;
}) {
  return {
    id: row.externalId,
    sequence: row.sequence,
    role: row.role as 'user' | 'assistant' | 'tool' | 'system',
    source: row.source as 'client' | 'gateway' | 'audit',
    model: row.model ?? undefined,
    provider: row.provider ?? undefined,
    agentMode: row.agentMode ?? undefined,
    agentRunId: row.agentRunId ?? undefined,
    requestId: row.requestId ?? undefined,
    tokensIn: row.tokensIn ?? undefined,
    tokensOut: row.tokensOut ?? undefined,
    stopReason: row.stopReason ?? undefined,
    outcome: row.outcome ?? undefined,
    errorCode: row.errorCode ?? undefined,
    latencyMs: row.latencyMs ?? undefined,
    toolCalls: Array.isArray(row.toolCalls) ? (row.toolCalls as Array<{
      name: string;
      toolUseId?: string;
      outcome?: 'ok' | 'error' | 'denied';
      isMutating: boolean;
    }>) : undefined,
    content: row.content ?? undefined,
    contentBlocks: Array.isArray(row.contentBlocks) ? row.contentBlocks : undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

function extractToolCallsFromRaw(raw: unknown): Array<{ name: string; toolUseId?: string; outcome?: string; isMutating: boolean }> {
  if (!raw || typeof raw !== 'object') return [];
  const record = raw as Record<string, unknown>;
  const content = Array.isArray(record.content) ? record.content : [];
  return content
    .filter((block) => block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use')
    .map((block) => {
      const item = block as Record<string, unknown>;
      const name = typeof item.name === 'string' ? item.name : 'unknown';
      const toolUseId = typeof item.id === 'string' ? item.id : undefined;
      return { name, toolUseId, outcome: 'ok' as const, isMutating: isMutatingTool(name) };
    });
}

function contentText(content: string | unknown[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const record = block as Record<string, unknown>;
      if (typeof record.text === 'string') return record.text;
      return '';
    })
    .join('');
}

export function createChatService(deps: { repo: ChatRepository; workspaces: Pick<WorkspacesRepository, 'findAccessibleWorkspace'> }) {
  const { repo, workspaces } = deps;

  async function requireSession(user: UserContext, workspaceId: string, sessionExternalId: string) {
    const workspace = await workspaces.findAccessibleWorkspace(user.id, user.email, workspaceId);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    const session = await repo.findSessionByExternalId(workspace.id, sessionExternalId);
    if (!session) throw notFound('Chat session not found', 'chat_session_not_found');
    return { workspace, session };
  }

  function validateMessageContent(session: { contentOptIn: boolean }, message: ChatMessageInput): void {
    if (message.content || message.contentBlocks) {
      if (!session.contentOptIn) {
        throw badRequest('Message content requires session contentOptIn', 'chat_content_forbidden');
      }
    }
    if (message.toolCalls && hasForbiddenGisContent(message.toolCalls)) {
      throw badRequest('Tool calls must not include GIS coordinates or geometries', 'chat_content_forbidden');
    }
  }

  async function upsertMessageRow(sessionId: string, session: { contentOptIn: boolean }, message: ChatMessageInput) {
    validateMessageContent(session, message);
    const existing = await repo.findMessageByExternalId(sessionId, message.id);
    if (existing && existing.sequence !== message.sequence) {
      throw conflict('Message id already exists with a different sequence', 'chat_message_conflict');
    }
    return repo.upsertMessage({
      sessionId,
      externalId: message.id,
      sequence: message.sequence,
      role: message.role,
      source: message.source,
      model: message.model,
      provider: message.provider,
      agentMode: message.agentMode,
      agentRunId: message.agentRunId,
      requestId: message.requestId,
      tokensIn: message.tokensIn,
      tokensOut: message.tokensOut,
      stopReason: message.stopReason,
      outcome: message.outcome,
      errorCode: message.errorCode,
      latencyMs: message.latencyMs,
      toolCalls: message.toolCalls ? toJsonValue(message.toolCalls) : undefined,
      content: session.contentOptIn ? message.content : undefined,
      contentBlocks: session.contentOptIn && message.contentBlocks ? toJsonValue(message.contentBlocks) : undefined,
    });
  }

  async function listMessagesInternal(
    user: UserContext,
    workspaceId: string,
    sessionExternalId: string,
    query: { afterSequence?: number; limit?: number },
  ) {
    assertChatSyncTier(user.tier);
    const { session } = await requireSession(user, workspaceId, sessionExternalId);
    const afterSequence = query.afterSequence ?? -1;
    const limit = query.limit ?? 50;
    const rows = await repo.listMessages(session.id, afterSequence, limit);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(toMessageResponse);
    return { sessionId: sessionExternalId, items, hasMore };
  }

  return {
    async putMessages(user: UserContext, workspaceId: string, sessionExternalId: string, messages: ChatMessageInput[]) {
      assertChatSyncTier(user.tier);
      const { session } = await requireSession(user, workspaceId, sessionExternalId);
      for (const message of messages) {
        await upsertMessageRow(session.id, session, message);
      }
      await repo.syncMessageCount(session.id);
      return listMessagesInternal(user, workspaceId, sessionExternalId, { afterSequence: -1, limit: 200 });
    },

    listMessages: listMessagesInternal,

    async recordGatewayTurn(
      user: UserContext,
      input: {
        workspaceId: string;
        sessionId: string;
        requestId: string;
        model: string;
        provider: string;
        agentMode?: string;
        agentRunId?: string;
        latencyMs?: number;
        userMessage: { content: string | unknown[] };
        completion: { text: string; usage: { input_tokens: number; output_tokens: number }; raw?: unknown; stopReason?: string };
      },
    ): Promise<void> {
      if (!CHAT_SYNC_TIERS.has(user.tier)) return;
      const workspace = await workspaces.findAccessibleWorkspace(user.id, user.email, input.workspaceId);
      if (!workspace) return;
      let session = await repo.findSessionByExternalId(workspace.id, input.sessionId);
      if (!session) {
        session = await repo.upsertSession({ workspaceId: workspace.id, externalId: input.sessionId });
      }
      const maxSeq = (await repo.maxSequence(session.id))._max.sequence ?? -1;
      const toolCalls = extractToolCallsFromRaw(input.completion.raw);
      const userContent = session.contentOptIn ? contentText(input.userMessage.content) : undefined;
      const assistantContent = session.contentOptIn ? input.completion.text : undefined;
      await repo.upsertMessage({
        sessionId: session.id,
        externalId: `${input.requestId}:user`,
        sequence: maxSeq + 1,
        role: 'user',
        source: 'gateway',
        model: input.model,
        requestId: input.requestId,
        agentMode: input.agentMode,
        agentRunId: input.agentRunId,
        content: userContent,
      });
      await repo.upsertMessage({
        sessionId: session.id,
        externalId: `${input.requestId}:assistant`,
        sequence: maxSeq + 2,
        role: 'assistant',
        source: 'gateway',
        model: input.model,
        provider: input.provider,
        requestId: input.requestId,
        agentMode: input.agentMode,
        agentRunId: input.agentRunId,
        tokensIn: input.completion.usage.input_tokens,
        tokensOut: input.completion.usage.output_tokens,
        stopReason: input.completion.stopReason,
        outcome: 'ok',
        latencyMs: input.latencyMs,
        toolCalls: toolCalls.length > 0 ? toJsonValue(toolCalls) : undefined,
        content: assistantContent,
      });
      await repo.syncMessageCount(session.id);
    },

    async recordErrorTurn(
      user: UserContext,
      input: {
        workspaceId: string;
        sessionId: string;
        requestId: string;
        model: string;
        errorCode: string;
        agentMode?: string;
        agentRunId?: string;
      },
    ): Promise<void> {
      if (!CHAT_SYNC_TIERS.has(user.tier)) return;
      const workspace = await workspaces.findAccessibleWorkspace(user.id, user.email, input.workspaceId);
      if (!workspace) return;
      let session = await repo.findSessionByExternalId(workspace.id, input.sessionId);
      if (!session) {
        session = await repo.upsertSession({ workspaceId: workspace.id, externalId: input.sessionId });
      }
      const maxSeq = (await repo.maxSequence(session.id))._max.sequence ?? -1;
      await repo.upsertMessage({
        sessionId: session.id,
        externalId: `${input.requestId}:error`,
        sequence: maxSeq + 1,
        role: 'assistant',
        source: 'gateway',
        model: input.model,
        requestId: input.requestId,
        agentMode: input.agentMode,
        agentRunId: input.agentRunId,
        outcome: 'error',
        errorCode: input.errorCode,
      });
      await repo.syncMessageCount(session.id);
    },

    classifyToolCalls,
    assertChatSyncTier,
    toMessageResponse,
    newRequestId: () => randomUUID(),
  };
}

export type ChatService = ReturnType<typeof createChatService>;
