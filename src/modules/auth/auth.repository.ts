import type { Database } from '../../core/prisma.js';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
}

export interface CreateSessionInput {
  userId: string;
  refreshTokenHash: string;
  expiresAt: Date;
  userAgent?: string | undefined;
  ip?: string | undefined;
}

export interface CreateApiTokenInput {
  userId: string;
  tokenHash: string;
  tokenPrefix: string;
  name?: string | undefined;
  expiresAt?: Date | undefined;
}

const userWithAccount = { include: { account: true } } as const;

/**
 * Auth data access. Prisma queries only — no business rules. Factory function, no class.
 */
export function createAuthRepository(prisma: Database) {
  return {
    findUserByEmail(email: string) {
      return prisma.user.findUnique({ where: { email }, ...userWithAccount });
    },

    findUserById(id: string) {
      return prisma.user.findUnique({ where: { id }, ...userWithAccount });
    },

    createUserWithAccount(input: CreateUserInput) {
      return prisma.user.create({
        data: {
          email: input.email,
          passwordHash: input.passwordHash,
          account: { create: {} },
        },
        ...userWithAccount,
      });
    },

    createSession(input: CreateSessionInput) {
      return prisma.session.create({
        data: {
          userId: input.userId,
          refreshTokenHash: input.refreshTokenHash,
          expiresAt: input.expiresAt,
          userAgent: input.userAgent ?? null,
          ip: input.ip ?? null,
        },
      });
    },

    findSessionByHash(refreshTokenHash: string) {
      return prisma.session.findUnique({ where: { refreshTokenHash } });
    },

    revokeSession(id: string, when: Date) {
      return prisma.session.update({ where: { id }, data: { revokedAt: when } });
    },

    createApiToken(input: CreateApiTokenInput) {
      return prisma.apiToken.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          tokenPrefix: input.tokenPrefix,
          name: input.name ?? null,
          expiresAt: input.expiresAt ?? null,
        },
      });
    },

    findApiTokenByHash(tokenHash: string) {
      return prisma.apiToken.findUnique({ where: { tokenHash } });
    },

    touchApiToken(id: string, when: Date) {
      return prisma.apiToken.update({ where: { id }, data: { lastUsedAt: when } });
    },
  };
}

export type AuthRepository = ReturnType<typeof createAuthRepository>;
