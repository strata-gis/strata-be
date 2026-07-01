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

    createRun(input: { userId: string; kind: string; status?: string; payload?: Prisma.InputJsonValue }) {
      return prisma.gisWorkerRun.create({ data: input });
    },

    findRun(userId: string, id: string) {
      return prisma.gisWorkerRun.findFirst({ where: { id, userId } });
    },

    findRunById(id: string) {
      return prisma.gisWorkerRun.findUnique({ where: { id } });
    },

    updateRun(id: string, data: { status?: string; result?: Prisma.InputJsonValue }) {
      return prisma.gisWorkerRun.update({ where: { id }, data });
    },
  };
}

export type PublicApiRepository = ReturnType<typeof createPublicApiRepository>;
