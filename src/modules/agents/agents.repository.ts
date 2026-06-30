import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createAgentsRepository(prisma: Database) {
  return {
    listPresets() {
      return prisma.agentPreset.findMany({ orderBy: { mode: 'asc' } });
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
