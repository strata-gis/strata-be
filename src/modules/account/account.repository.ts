import type { Database } from '../../core/prisma.js';

/** Account data access. Prisma queries only — factory function, no class. */
export function createAccountRepository(prisma: Database) {
  return {
    findByUserId(userId: string) {
      return prisma.account.findUnique({ where: { userId }, include: { user: true } });
    },

    updateByUserId(userId: string, data: { displayName: string | null }) {
      return prisma.account.update({ where: { userId }, data, include: { user: true } });
    },
  };
}

export type AccountRepository = ReturnType<typeof createAccountRepository>;
