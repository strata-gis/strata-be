import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface ChatMessageRow {
  sessionId: string;
  externalId: string;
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
  toolCalls?: Prisma.InputJsonValue;
  content?: string;
  contentBlocks?: Prisma.InputJsonValue;
}

function upsertMessageArgs(input: ChatMessageRow) {
  const { sessionId, externalId, ...data } = input;
  return {
    where: { sessionId_externalId: { sessionId, externalId } },
    create: { sessionId, externalId, ...data },
    update: data,
  };
}

export function createChatRepository(prisma: Database) {
  return {
    findSessionByExternalId(workspaceId: string, externalId: string) {
      return prisma.chatSession.findUnique({
        where: { workspaceId_externalId: { workspaceId, externalId } },
      });
    },

    upsertSession(input: {
      workspaceId: string;
      externalId: string;
      title?: string;
      agent?: string;
      contentOptIn?: boolean;
    }) {
      const { workspaceId, externalId, ...data } = input;
      return prisma.chatSession.upsert({
        where: { workspaceId_externalId: { workspaceId, externalId } },
        create: { workspaceId, externalId, ...data },
        update: data,
      });
    },

    upsertMessage(input: ChatMessageRow) {
      return prisma.chatMessage.upsert(upsertMessageArgs(input));
    },

    // All-or-nothing batch: upserts every row and refreshes the session's
    // messageCount in a single transaction, so a failing row never leaves a
    // partially synced batch or a stale counter behind.
    async upsertMessagesAtomic(sessionId: string, rows: ChatMessageRow[]) {
      await prisma.$transaction(async (tx) => {
        for (const row of rows) {
          await tx.chatMessage.upsert(upsertMessageArgs(row));
        }
        const count = await tx.chatMessage.count({ where: { sessionId } });
        await tx.chatSession.update({ where: { id: sessionId }, data: { messageCount: count } });
      });
    },

    findMessageByExternalId(sessionId: string, externalId: string) {
      return prisma.chatMessage.findUnique({
        where: { sessionId_externalId: { sessionId, externalId } },
      });
    },

    findMessagesByExternalIds(sessionId: string, externalIds: string[]) {
      return prisma.chatMessage.findMany({
        where: { sessionId, externalId: { in: externalIds } },
      });
    },

    listMessages(sessionId: string, afterSequence: number, limit: number) {
      return prisma.chatMessage.findMany({
        where: { sessionId, sequence: { gt: afterSequence } },
        orderBy: { sequence: 'asc' },
        take: limit + 1,
      });
    },

    countMessages(sessionId: string) {
      return prisma.chatMessage.count({ where: { sessionId } });
    },

    maxSequence(sessionId: string) {
      return prisma.chatMessage.aggregate({
        where: { sessionId },
        _max: { sequence: true },
      });
    },

    async syncMessageCount(sessionId: string) {
      const count = await prisma.chatMessage.count({ where: { sessionId } });
      return prisma.chatSession.update({
        where: { id: sessionId },
        data: { messageCount: count },
      });
    },

    findSessionById(id: string) {
      return prisma.chatSession.findUnique({
        where: { id },
        include: {
          messages: { orderBy: { sequence: 'desc' }, take: 1, select: { outcome: true } },
          workspace: { include: { owner: { include: { account: true } } } },
        },
      });
    },

    findAccessibleSession(userId: string, email: string, sessionId: string) {
      return prisma.chatSession.findFirst({
        where: {
          OR: [{ id: sessionId }, { externalId: sessionId }],
          workspace: {
            deletionRequestedAt: null,
            OR: [{ ownerId: userId }, { members: { some: { OR: [{ userId }, { email }] } } }],
          },
        },
      });
    },

    listAccessibleSessions(input: {
      userId: string;
      email: string;
      cursorUpdatedAt?: Date;
      cursorId?: string;
      limit: number;
    }) {
      const cursor = input.cursorUpdatedAt && input.cursorId
        ? {
            OR: [
              { updatedAt: { lt: input.cursorUpdatedAt } },
              { updatedAt: input.cursorUpdatedAt, id: { lt: input.cursorId } },
            ],
          }
        : {};
      return prisma.chatSession.findMany({
        where: {
          workspace: {
            deletionRequestedAt: null,
            OR: [{ ownerId: input.userId }, { members: { some: { OR: [{ userId: input.userId }, { email: input.email }] } } }],
          },
          ...cursor,
        },
        include: {
          messages: { orderBy: { sequence: 'desc' }, take: 1, select: { outcome: true } },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
      });
    },

    listStaffSessions(input: {
      from?: Date;
      to?: Date;
      outcome?: string;
      q?: string;
      cursorUpdatedAt?: Date;
      cursorId?: string;
      limit: number;
    }) {
      const cursor = input.cursorUpdatedAt && input.cursorId
        ? {
            OR: [
              { updatedAt: { lt: input.cursorUpdatedAt } },
              { updatedAt: input.cursorUpdatedAt, id: { lt: input.cursorId } },
            ],
          }
        : {};
      return prisma.chatSession.findMany({
        where: {
          updatedAt: input.from || input.to ? { gte: input.from, lte: input.to } : undefined,
          messages: input.outcome || input.q
            ? {
                some: {
                  outcome: input.outcome,
                  content: input.q ? { contains: input.q, mode: 'insensitive' } : undefined,
                },
              }
            : undefined,
          ...cursor,
        },
        include: {
          messages: { orderBy: { sequence: 'desc' }, take: 1, select: { outcome: true } },
          workspace: { include: { owner: { include: { account: true } } } },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
      });
    },

    deleteSessionsOlderThan(cutoff: Date) {
      return prisma.chatSession.deleteMany({ where: { updatedAt: { lt: cutoff } } });
    },
  };
}

export type ChatRepository = ReturnType<typeof createChatRepository>;
