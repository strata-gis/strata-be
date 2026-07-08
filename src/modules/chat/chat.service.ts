import { randomUUID } from 'node:crypto';
import type { Tier } from '../../generated/prisma/index.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenGisContent } from '../../core/privacy.js';
import { classifyToolCalls } from '../../core/tools.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import { contentText, extractToolCallsFromRaw, sanitizeToolCalls, toMessageResponse, type ChatMessageInput } from './chat.mappers.js';
import type { ChatMessageRow, ChatRepository } from './chat.repository.js';

const CHAT_SYNC_TIERS = new Set<Tier>(['PRO', 'ULTRA', 'ENTERPRISE']);

export type { ChatMessageInput };

function assertChatSyncTier(tier: Tier): void {
  if (!CHAT_SYNC_TIERS.has(tier)) {
    throw forbidden('Chat message sync requires a Pro plan or higher', 'chat_sync_forbidden');
  }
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

  function buildMessageRow(sessionId: string, session: { contentOptIn: boolean }, message: ChatMessageInput): ChatMessageRow {
    return {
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
      toolCalls: message.toolCalls ? toJsonValue(sanitizeToolCalls(message.toolCalls)) : undefined,
      content: session.contentOptIn ? message.content : undefined,
      contentBlocks: session.contentOptIn && message.contentBlocks ? toJsonValue(message.contentBlocks) : undefined,
    };
  }

  // Validates the whole batch before any write so a bad message cannot leave a
  // partially synced batch behind.
  async function assertBatchConsistent(sessionId: string, session: { contentOptIn: boolean }, messages: ChatMessageInput[]) {
    const sequenceById = new Map<string, number>();
    for (const message of messages) {
      validateMessageContent(session, message);
      const seen = sequenceById.get(message.id);
      if (seen !== undefined && seen !== message.sequence) {
        throw conflict('Message id already exists with a different sequence', 'chat_message_conflict');
      }
      sequenceById.set(message.id, message.sequence);
    }
    const existing = await repo.findMessagesByExternalIds(sessionId, [...sequenceById.keys()]);
    for (const row of existing) {
      if (sequenceById.get(row.externalId) !== row.sequence) {
        throw conflict('Message id already exists with a different sequence', 'chat_message_conflict');
      }
    }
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
      await assertBatchConsistent(session.id, session, messages);
      await repo.upsertMessagesAtomic(session.id, messages.map((message) => buildMessageRow(session.id, session, message)));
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
      await repo.upsertMessagesAtomic(session.id, [
        {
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
        },
        {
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
        },
      ]);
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
      await repo.upsertMessagesAtomic(session.id, [
        {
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
        },
      ]);
    },

    classifyToolCalls,
    assertChatSyncTier,
    toMessageResponse,
    newRequestId: () => randomUUID(),
  };
}

export type ChatService = ReturnType<typeof createChatService>;
