import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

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

    upsertMessage(input: {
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
    }) {
      const { sessionId, externalId, ...data } = input;
      return prisma.chatMessage.upsert({
        where: { sessionId_externalId: { sessionId, externalId } },
        create: { sessionId, externalId, ...data },
        update: data,
      });
    },

    findMessageByExternalId(sessionId: string, externalId: string) {
      return prisma.chatMessage.findUnique({
        where: { sessionId_externalId: { sessionId, externalId } },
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
  };
}

export type ChatRepository = ReturnType<typeof createChatRepository>;
