import { notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { ChatRepository } from './chat.repository.js';
import { toMessageResponse } from './chat.mappers.js';

export function decodeCursor(cursor?: string): { cursorUpdatedAt?: Date; cursorId?: string } {
  if (!cursor) return {};
  const raw = Buffer.from(cursor, 'base64url').toString();
  const tab = raw.indexOf('\t');
  if (tab < 0) return {};
  const date = new Date(raw.slice(0, tab));
  const cursorId = raw.slice(tab + 1);
  if (!cursorId || Number.isNaN(date.getTime())) return {};
  return { cursorUpdatedAt: date, cursorId };
}

export function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(`${updatedAt.toISOString()}\t${id}`).toString('base64url');
}

export function toConversation(row: {
  id: string;
  workspaceId: string;
  externalId: string;
  title: string | null;
  messageCount: number;
  updatedAt: Date;
  messages: Array<{ outcome: string | null }>;
}) {
  return {
    id: row.id,
    sessionId: row.externalId,
    workspaceId: row.workspaceId,
    title: row.title ?? undefined,
    messageCount: row.messageCount,
    updatedAt: row.updatedAt.toISOString(),
    lastOutcome: row.messages[0]?.outcome ?? undefined,
  };
}

export async function pageMessages(
  repo: ChatRepository,
  sessionId: string,
  externalId: string,
  query: { afterSequence?: number; limit?: number },
) {
  const afterSequence = query.afterSequence ?? -1;
  const limit = query.limit ?? 50;
  const rows = await repo.listMessages(sessionId, afterSequence, limit);
  return { sessionId: externalId, items: rows.slice(0, limit).map(toMessageResponse), hasMore: rows.length > limit };
}

export function createConversationQueries(repo: ChatRepository) {
  return {
    async listMyConversations(user: UserContext, query: { cursor?: string; limit?: number }) {
      const limit = query.limit ?? 20;
      const rows = await repo.listAccessibleSessions({ userId: user.id, email: user.email, limit, ...decodeCursor(query.cursor) });
      const items = rows.slice(0, limit).map(toConversation);
      const next = rows.length > limit ? rows[limit - 1] : undefined;
      return { items, nextCursor: next ? encodeCursor(next.updatedAt, next.id) : undefined };
    },

    async listMyMessages(user: UserContext, sessionId: string, query: { afterSequence?: number; limit?: number }) {
      const session = await repo.findAccessibleSession(user.id, user.email, sessionId);
      if (!session) throw notFound('Chat session not found', 'chat_session_not_found');
      return pageMessages(repo, session.id, session.externalId, query);
    },

    async listStaffConversations(query: {
      from?: string;
      to?: string;
      outcome?: string;
      q?: string;
      cursor?: string;
      limit?: number;
    }) {
      const limit = query.limit ?? 20;
      const rows = await repo.listStaffSessions({
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        outcome: query.outcome,
        q: query.q,
        limit,
        ...decodeCursor(query.cursor),
      });
      const items = rows.slice(0, limit).map((row) => ({
        ...toConversation(row),
        email: row.workspace.owner.email,
        tier: row.workspace.owner.account?.tier,
      }));
      const next = rows.length > limit ? rows[limit - 1] : undefined;
      return { items, nextCursor: next ? encodeCursor(next.updatedAt, next.id) : undefined };
    },

    async getStaffConversation(sessionId: string, query: { afterSequence?: number; limit?: number }) {
      const session = await repo.findSessionById(sessionId);
      if (!session) throw notFound('Chat session not found', 'chat_session_not_found');
      const messages = await pageMessages(repo, session.id, session.externalId, query);
      return {
        ...toConversation(session),
        email: session.workspace.owner.email,
        tier: session.workspace.owner.account?.tier,
        ...messages,
      };
    },
  };
}
