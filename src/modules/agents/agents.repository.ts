import type { Prisma } from '../../generated/prisma/index.js';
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
      status: string;
      model?: string;
      requestedTools: string[];
      clientSessionId?: string;
      expiresAt?: Date;
      metadata?: Prisma.InputJsonValue;
    }) {
      return prisma.agentRun.create({ data: input });
    },

    findRun(userId: string, id: string) {
      return prisma.agentRun.findFirst({ where: { id, userId } });
    },

    updateRun(id: string, data: { status?: string; approvedAt?: Date; expiresAt?: Date; completedAt?: Date; revokedAt?: Date }) {
      return prisma.agentRun.update({ where: { id }, data });
    },

    extendSessionRuns(userId: string, clientSessionId: string, now: Date, expiresAt: Date) {
      return prisma.agentRun.updateMany({
        where: { userId, clientSessionId, status: { in: ['approval_required', 'approved'] }, expiresAt: { gt: now } },
        data: { expiresAt },
      });
    },

    revokeSessionRuns(userId: string, clientSessionId: string, now: Date) {
      return prisma.agentRun.updateMany({
        where: { userId, clientSessionId, status: { in: ['approval_required', 'approved'] } },
        data: { status: 'revoked', revokedAt: now },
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
