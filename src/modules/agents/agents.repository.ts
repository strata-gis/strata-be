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
      metadata?: Prisma.InputJsonValue;
    }) {
      return prisma.agentRun.create({ data: input });
    },

    findRun(userId: string, id: string) {
      return prisma.agentRun.findFirst({ where: { id, userId } });
    },

    updateRunStatus(id: string, status: string, approvedAt?: Date) {
      return prisma.agentRun.update({ where: { id }, data: { status, approvedAt } });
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
