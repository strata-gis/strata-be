import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createPublicApiRepository(prisma: Database) {
  return {
    createApiKey(input: { userId: string; name?: string; tokenHash: string; tokenPrefix: string; scopes: string[] }) {
      return prisma.publicApiKey.create({ data: input });
    },

    listApiKeys(userId: string) {
      return prisma.publicApiKey.findMany({ where: { userId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
    },

    findApiKeyByHash(tokenHash: string) {
      return prisma.publicApiKey.findUnique({
        where: { tokenHash },
        include: { user: { include: { account: true } } },
      });
    },

    revokeApiKey(userId: string, id: string, revokedAt: Date) {
      return prisma.publicApiKey.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt } });
    },

    async createRun(input: { userId: string; workspaceId: string; agentJobId: string; kind: string; status?: string; payload?: Prisma.InputJsonValue;
      idempotencyKey: string; payloadHash: string }) {
      const { agentJobId, ...data } = input;
      return prisma.$transaction(async (tx) => {
        const run = await tx.gisWorkerRun.create({ data });
        await tx.agentJob.update({ where: { id: agentJobId }, data: { gisWorkerRunId: run.id } });
        return { ...run, agentJob: { id: agentJobId } };
      });
    },

    findRunByAgentJob(agentJobId: string) {
      return prisma.gisWorkerRun.findFirst({ where: { agentJob: { is: { id: agentJobId } } }, include: { agentJob: true } });
    },

    findRunByKey(workspaceId: string, idempotencyKey: string) {
      return prisma.gisWorkerRun.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey } }, include: { agentJob: true } });
    },

    findRun(workspaceId: string, id: string) {
      return prisma.gisWorkerRun.findFirst({ where: { id, workspaceId }, include: { agentJob: true } });
    },

    findRunById(id: string) {
      return prisma.gisWorkerRun.findUnique({ where: { id }, include: { agentJob: true } });
    },

    updateRun(id: string, data: { status?: string; result?: Prisma.InputJsonValue }) {
      return prisma.gisWorkerRun.update({ where: { id }, data, include: { agentJob: true } });
    },
    markAgentRunning(agentJobId: string) {
      return prisma.agentJob.update({ where: { id: agentJobId }, data: { status: 'RUNNING', phase: 'gis_worker', startedAt: new Date() } });
    },
  };
}

export type PublicApiRepository = ReturnType<typeof createPublicApiRepository>;
