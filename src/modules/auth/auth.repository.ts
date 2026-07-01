import type { OAuthProvider } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
}

export interface CreateOAuthIdentityInput {
  userId: string;
  provider: OAuthProvider;
  subject: string;
}

export interface CreateOAuthUserInput {
  email: string;
  provider: OAuthProvider;
  subject: string;
}

export interface CreateOAuthStateInput {
  stateHash: string;
  provider: OAuthProvider;
  codeVerifier: string;
  expiresAt: Date;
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

    listSessions(userId: string) {
      return prisma.session.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          userAgent: true,
          ip: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    },

    findSessionByIdForUser(id: string, userId: string) {
      return prisma.session.findFirst({ where: { id, userId } });
    },

    revokeSessionForUser(id: string, userId: string, when: Date) {
      return prisma.session.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: when } });
    },

    revokeAllSessionsForUser(userId: string, when: Date) {
      return prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: when } });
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

    listApiTokens(userId: string) {
      return prisma.apiToken.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          tokenPrefix: true,
          name: true,
          lastUsedAt: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    },

    findApiTokenByIdForUser(id: string, userId: string) {
      return prisma.apiToken.findFirst({ where: { id, userId } });
    },

    revokeApiTokenForUser(id: string, userId: string, when: Date) {
      return prisma.apiToken.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: when } });
    },

    findOAuthIdentity(provider: OAuthProvider, subject: string) {
      return prisma.oAuthIdentity.findUnique({ where: { provider_subject: { provider, subject } } });
    },

    createOAuthIdentity(input: CreateOAuthIdentityInput) {
      return prisma.oAuthIdentity.create({
        data: { userId: input.userId, provider: input.provider, subject: input.subject },
      });
    },

    /** Creates an OAuth-only user (passwordHash null) with its account and linked identity atomically. */
    createOAuthUserWithAccount(input: CreateOAuthUserInput) {
      return prisma.user.create({
        data: {
          email: input.email,
          account: { create: {} },
          oauthIdentities: { create: { provider: input.provider, subject: input.subject } },
        },
        ...userWithAccount,
      });
    },

    createOAuthState(input: CreateOAuthStateInput) {
      return prisma.oAuthState.create({
        data: input,
      });
    },

    async consumeOAuthState(stateHash: string, now: Date) {
      const state = await prisma.oAuthState.findUnique({ where: { stateHash } });
      if (!state || state.consumedAt || state.expiresAt <= now) {
        return null;
      }
      const consumed = await prisma.oAuthState.updateMany({
        where: { stateHash, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      return consumed.count === 1 ? state : null;
    },
  };
}

export type AuthRepository = ReturnType<typeof createAuthRepository>;
