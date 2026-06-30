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

    createRun(input: { userId: string; kind: string; payload?: Prisma.InputJsonValue }) {
      return prisma.gisWorkerRun.create({ data: input });
    },

    findRun(userId: string, id: string) {
      return prisma.gisWorkerRun.findFirst({ where: { id, userId } });
    },
  };
}

export type PublicApiRepository = ReturnType<typeof createPublicApiRepository>;
