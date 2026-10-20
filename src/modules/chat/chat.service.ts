import { randomUUID } from 'node:crypto';
import type { Prisma, Tier } from '../../generated/prisma/index.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenGisContent } from '../../core/privacy.js';
import { classifyToolCalls } from '../../core/tools.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspaceAuthorizer, WorkspaceCapability } from '../workspaces/workspaces.authorizer.js';
import { createConversationQueries, pageMessages } from './chat.conversations.js';
import { contentText, extractToolCallsFromRaw, sanitizeToolCalls, toMessageResponse, type ChatMessageInput } from './chat.mappers.js';
import {
  conversationTitle,
  MANAGED_INBOX_FINGERPRINT,
  MANAGED_INBOX_NAME,
  sanitizePersistedText,
} from './chat.persist.js';
import { isSequenceTaken, type ChatMessageRow, type ChatRepository } from './chat.repository.js';

const CHAT_SYNC_TIERS = new Set<Tier>(['PRO', 'ULTRA', 'ENTERPRISE']);

export type { ChatMessageInput };

export function assertChatSyncTier(tier: Tier): void {
  if (!CHAT_SYNC_TIERS.has(tier)) {
    throw forbidden('Chat message sync requires a Pro plan or higher', 'chat_sync_forbidden');
  }
}

export function createChatService(deps: {
  repo: ChatRepository;
  authorize: WorkspaceAuthorizer;
  upsertInbox: (input: {
    ownerId: string;
    fingerprint: string;
    name: string;
    settings?: Prisma.InputJsonValue;
  }) => Promise<{ id: string }>;
}) {
  const { repo, authorize, upsertInbox } = deps;
  const conversations = createConversationQueries(repo);

  async function requireSession(user: UserContext, workspaceId: string, sessionExternalId: string, capability: WorkspaceCapability) {
    const workspace = (await authorize(user, workspaceId, capability)).workspace;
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
    const { session } = await requireSession(user, workspaceId, sessionExternalId, 'read');
    return pageMessages(repo, session.id, sessionExternalId, query);
  }

  async function resolvePersistWorkspace(user: UserContext, workspaceId?: string) {
    if (workspaceId) {
      const authorized = await authorize(user, workspaceId, 'write').catch(() => null);
      if (authorized) return authorized.workspace;
    }
    return upsertInbox({
      ownerId: user.id,
      fingerprint: MANAGED_INBOX_FINGERPRINT,
      name: MANAGED_INBOX_NAME,
      settings: toJsonValue({ kind: 'managed-inbox' }),
    });
  }

  async function loadOrCreateSession(workspaceId: string, externalId: string, title?: string) {
    const existing = await repo.findSessionByExternalId(workspaceId, externalId);
    if (existing) {
      if (!existing.title && title) {
        return repo.upsertSession({ workspaceId, externalId, title, contentOptIn: true });
      }
      return existing;
    }
    return repo.upsertSession({ workspaceId, externalId, title, contentOptIn: true });
  }

  return {
    async putMessages(user: UserContext, workspaceId: string, sessionExternalId: string, messages: ChatMessageInput[]) {
      assertChatSyncTier(user.tier);
      const { session } = await requireSession(user, workspaceId, sessionExternalId, 'write');
      await assertBatchConsistent(session.id, session, messages);
      const rows = messages.map((message) => buildMessageRow(session.id, session, message));
      await repo.upsertMessagesAtomic(session.id, rows).catch((error: unknown) => {
        // A new id on a sequence the session already uses, stored by the client or by a gateway turn.
        if (isSequenceTaken(error)) {
          throw conflict('Message sequence is already used by another message', 'chat_message_conflict');
        }
        throw error;
      });
      return listMessagesInternal(user, workspaceId, sessionExternalId, { afterSequence: -1, limit: 200 });
    },

    listMessages: listMessagesInternal,
    listMyConversations: conversations.listMyConversations,
    listMyMessages: conversations.listMyMessages,
    listStaffConversations: conversations.listStaffConversations,
    getStaffConversation: conversations.getStaffConversation,

    async recordGatewayTurn(
      user: UserContext,
      input: {
        workspaceId?: string;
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
      const workspace = await resolvePersistWorkspace(user, input.workspaceId);
      const userContent = sanitizePersistedText(contentText(input.userMessage.content));
      const session = await loadOrCreateSession(workspace.id, input.sessionId, userContent ? conversationTitle(userContent) : undefined);
      const toolCalls = extractToolCallsFromRaw(input.completion.raw);
      await repo.appendMessages(session.id, (nextSequence) => [
        {
          sessionId: session.id,
          externalId: `${input.requestId}:user`,
          sequence: nextSequence,
          role: 'user',
          source: 'gateway',
          model: input.model,
          requestId: input.requestId,
          agentMode: input.agentMode,
          agentRunId: input.agentRunId,
          content: session.contentOptIn ? userContent : undefined,
        },
        {
          sessionId: session.id,
          externalId: `${input.requestId}:assistant`,
          sequence: nextSequence + 1,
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
          content: session.contentOptIn ? sanitizePersistedText(input.completion.text) : undefined,
        },
      ]);
    },

    async recordErrorTurn(
      user: UserContext,
      input: {
        workspaceId?: string;
        sessionId: string;
        requestId: string;
        model: string;
        errorCode: string;
        agentMode?: string;
        agentRunId?: string;
        userMessage?: { content: string | unknown[] };
      },
    ): Promise<void> {
      const workspace = await resolvePersistWorkspace(user, input.workspaceId);
      const userContent = input.userMessage ? sanitizePersistedText(contentText(input.userMessage.content)) : undefined;
      const session = await loadOrCreateSession(workspace.id, input.sessionId, userContent ? conversationTitle(userContent) : undefined);
      await repo.appendMessages(session.id, (nextSequence) => {
        let sequence = nextSequence;
        const rows: ChatMessageRow[] = [];
        if (input.userMessage) {
          rows.push({
            sessionId: session.id,
            externalId: `${input.requestId}:user`,
            sequence,
            role: 'user',
            source: 'gateway',
            model: input.model,
            requestId: input.requestId,
            agentMode: input.agentMode,
            agentRunId: input.agentRunId,
            content: session.contentOptIn ? userContent : undefined,
          });
          sequence += 1;
        }
        rows.push({
          sessionId: session.id,
          externalId: `${input.requestId}:error`,
          sequence,
          role: 'assistant',
          source: 'gateway',
          model: input.model,
          requestId: input.requestId,
          agentMode: input.agentMode,
          agentRunId: input.agentRunId,
          outcome: 'error' as const,
          errorCode: input.errorCode,
        });
        return rows;
      });
    },

    async purgeExpired(olderThan: Date) {
      return repo.deleteSessionsOlderThan(olderThan);
    },

    classifyToolCalls,
    assertChatSyncTier,
    toMessageResponse,
    newRequestId: () => randomUUID(),
  };
}

export type ChatService = ReturnType<typeof createChatService>;
