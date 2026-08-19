import type { Prisma, AgentRunStatus } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createAgentsRepository(prisma: Database) {
  return {
    listPresets() {
      return prisma.agentPreset.findMany({ orderBy: { mode: 'asc' } });
    },

    createRun(input: {
      userId: string;
      workspaceId?: string;
      mode: string;
      status: AgentRunStatus;
      model?: string;
      requestedTools: string[];
      clientSessionId?: string;
      expiresAt?: Date;
      maxExpiresAt?: Date;
      roundCount?: number;
      maxToolRounds?: number;
      metadata?: Prisma.InputJsonValue;
    }) {
      return prisma.agentRun.create({ data: input });
    },

    findRun(userId: string, id: string) {
      return prisma.agentRun.findFirst({ where: { id, userId } });
    },

    listSessionRuns(userId: string, clientSessionId: string) {
      return prisma.agentRun.findMany({ where: { userId, clientSessionId } });
    },

    updateRun(id: string, data: {
      status?: AgentRunStatus;
      approvedAt?: Date;
      expiresAt?: Date;
      maxExpiresAt?: Date;
      completedAt?: Date;
      revokedAt?: Date;
    }) {
      return prisma.agentRun.update({ where: { id }, data });
    },

    extendSessionRuns(userId: string, clientSessionId: string, now: Date, expiresAt: Date) {
      return prisma.agentRun.updateMany({
        where: {
          userId,
          clientSessionId,
          status: { in: ['approval_required', 'approved'] },
          expiresAt: { gt: now },
          OR: [{ maxExpiresAt: null }, { maxExpiresAt: { gt: now } }],
        },
        data: { expiresAt },
      });
    },

    revokeSessionRuns(userId: string, clientSessionId: string, now: Date) {
      return prisma.agentRun.updateMany({
        where: { userId, clientSessionId, status: { in: ['approval_required', 'approved'] } },
        data: { status: 'revoked', revokedAt: now },
      });
    },

    incrementRound(id: string, maxToolRounds: number) {
      return prisma.agentRun.updateMany({
        where: { id, roundCount: { lt: maxToolRounds } },
        data: { roundCount: { increment: 1 } },
      });
    },

    createAuditEvent(input: {
      userId: string;
      workspaceId?: string;
      type: string;
      toolName?: string;
      outcome?: string;
      metadata?: Prisma.InputJsonValue;
    }) {
      return prisma.auditEvent.create({ data: input });
    },
  };
}

export type AgentsRepository = ReturnType<typeof createAgentsRepository>;
