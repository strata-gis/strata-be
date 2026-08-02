import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { AppConfig } from '../../core/config.js';
import { conflict, forbidden, notFound, unauthorized } from '../../core/errors.js';
import { generateApiToken, generateOpaqueToken, hashToken } from '../../core/tokens.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { AuthRepository } from './auth.repository.js';
import type { AccessTokenPayload, AuthTokens, MintedApiToken, UserContext } from './auth.types.js';

type UserWithAccount = NonNullable<Awaited<ReturnType<AuthRepository['findUserById']>>>;
type SessionRecord = Awaited<ReturnType<AuthRepository['listSessions']>>[number];
type ApiTokenRecord = Awaited<ReturnType<AuthRepository['listApiTokens']>>[number];

export interface RequestMeta {
  userAgent?: string | undefined;
  ip?: string | undefined;
}

export interface AuthServiceDeps {
  repo: AuthRepository;
  config: Pick<AppConfig, 'ACCESS_TOKEN_TTL' | 'REFRESH_TOKEN_TTL'>;
  signAccessToken: (payload: AccessTokenPayload) => string;
  creditsService: Pick<CreditsService, 'grantSignupStarter'>;
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const toUserContext = (user: UserWithAccount): UserContext => ({
  id: user.id,
  email: user.email,
  tier: user.account?.tier ?? 'FREE',
  status: user.status,
  role: user.role,
});

const dateOrNull = (value: Date | null): string | null => (value ? value.toISOString() : null);

const toSessionInfo = (session: SessionRecord) => ({
  id: session.id,
  userAgent: session.userAgent,
  ip: session.ip,
  expiresAt: session.expiresAt.toISOString(),
  revokedAt: dateOrNull(session.revokedAt),
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
});

const toApiTokenInfo = (token: ApiTokenRecord) => ({
  id: token.id,
  tokenPrefix: token.tokenPrefix,
  name: token.name,
  lastUsedAt: dateOrNull(token.lastUsedAt),
  expiresAt: dateOrNull(token.expiresAt),
  revokedAt: dateOrNull(token.revokedAt),
  createdAt: token.createdAt.toISOString(),
  updatedAt: token.updatedAt.toISOString(),
});

/**
 * Authentication business logic. Issues a short-lived JWT access token plus a rotating opaque
 * refresh token (web flow), and mints long-lived opaque API tokens for the desktop/CLI.
 * Only hashes of refresh/API tokens are ever persisted.
 */
export function createAuthService(deps: AuthServiceDeps) {
  const { repo, config, signAccessToken, creditsService } = deps;

  async function issueTokens(user: UserWithAccount, meta: RequestMeta): Promise<AuthTokens> {
    const tier = user.account?.tier ?? 'FREE';
    const accessToken = signAccessToken({ sub: user.id, email: user.email, tier });
    const refreshToken = generateOpaqueToken(48);
    const expiresAt = new Date(Date.now() + config.REFRESH_TOKEN_TTL * 1000);
    await repo.createSession({
      userId: user.id,
      refreshTokenHash: hashToken(refreshToken),
      expiresAt,
      userAgent: meta.userAgent,
      ip: meta.ip,
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: config.ACCESS_TOKEN_TTL };
  }

  return {
    async register(
      input: { email: string; password: string },
      meta: RequestMeta = {},
    ): Promise<{ tokens: AuthTokens; user: UserContext }> {
      const email = normalizeEmail(input.email);
      if (await repo.findUserByEmail(email)) {
        throw conflict('Email already registered', 'email_taken');
      }
      const passwordHash = await argonHash(input.password);
      let user: UserWithAccount;
      try {
        user = await repo.createUserWithAccount({ email, passwordHash });
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') {
          throw conflict('Email already registered', 'email_taken');
        }
        throw error;
      }
      if (user.account) {
        await creditsService.grantSignupStarter(user.account.id); // idempotent, never throws
      }
      return { tokens: await issueTokens(user, meta), user: toUserContext(user) };
    },

    async login(
      input: { email: string; password: string },
      meta: RequestMeta = {},
    ): Promise<{ tokens: AuthTokens; user: UserContext }> {
      const user = await repo.findUserByEmail(normalizeEmail(input.email));
      if (!user || !user.passwordHash) {
        throw unauthorized('Invalid email or password', 'invalid_credentials');
      }
      if (!(await argonVerify(user.passwordHash, input.password))) {
        throw unauthorized('Invalid email or password', 'invalid_credentials');
      }
      if (user.status === 'SUSPENDED') {
        throw forbidden('Account suspended', 'account_suspended');
      }
      return { tokens: await issueTokens(user, meta), user: toUserContext(user) };
    },

    async refresh(refreshToken: string, meta: RequestMeta = {}): Promise<{ tokens: AuthTokens }> {
      const session = await repo.findSessionByHash(hashToken(refreshToken));
      const now = new Date();
      if (!session || session.revokedAt || session.expiresAt <= now) {
        throw unauthorized('Invalid or expired refresh token', 'invalid_refresh_token');
      }
      const user = await repo.findUserById(session.userId);
      if (!user) {
        throw unauthorized('User no longer exists', 'invalid_refresh_token');
      }
      if (user.status === 'SUSPENDED') {
        throw forbidden('Account suspended', 'account_suspended');
      }
      await repo.revokeSession(session.id, now); // rotate: old refresh token is now invalid
      return { tokens: await issueTokens(user, meta) };
    },

    async logout(refreshToken: string): Promise<{ success: boolean }> {
      const session = await repo.findSessionByHash(hashToken(refreshToken));
      if (session && !session.revokedAt) {
        await repo.revokeSession(session.id, new Date());
      }
      return { success: true };
    },

    async listSessions(userId: string): Promise<{ sessions: ReturnType<typeof toSessionInfo>[] }> {
      const sessions = await repo.listSessions(userId);
      return { sessions: sessions.map(toSessionInfo) };
    },

    async revokeSession(userId: string, sessionId: string): Promise<{ success: boolean }> {
      const session = await repo.findSessionByIdForUser(sessionId, userId);
      if (!session) {
        throw notFound('Session not found', 'session_not_found');
      }
      if (!session.revokedAt) {
        await repo.revokeSessionForUser(sessionId, userId, new Date());
      }
      return { success: true };
    },

    async logoutAll(userId: string): Promise<{ success: boolean }> {
      await repo.revokeAllSessionsForUser(userId, new Date());
      return { success: true };
    },

    async mintApiToken(userId: string, name?: string): Promise<MintedApiToken> {
      const { token, tokenPrefix } = generateApiToken();
      const created = await repo.createApiToken({ userId, tokenHash: hashToken(token), tokenPrefix, name });
      return { id: created.id, token, tokenPrefix, name: created.name };
    },

    async listApiTokens(userId: string): Promise<{ tokens: ReturnType<typeof toApiTokenInfo>[] }> {
      const tokens = await repo.listApiTokens(userId);
      return { tokens: tokens.map(toApiTokenInfo) };
    },

    async revokeApiToken(userId: string, tokenId: string): Promise<{ success: boolean }> {
      const token = await repo.findApiTokenByIdForUser(tokenId, userId);
      if (!token) {
        throw notFound('Token not found', 'token_not_found');
      }
      if (!token.revokedAt) {
        await repo.revokeApiTokenForUser(tokenId, userId, new Date());
      }
      return { success: true };
    },

    /** Resolves an opaque API token to its user, or null if missing/revoked/expired. */
    async authenticateApiToken(rawToken: string): Promise<UserContext | null> {
      const record = await repo.findApiTokenByHash(hashToken(rawToken));
      const now = new Date();
      if (!record || record.revokedAt || (record.expiresAt && record.expiresAt <= now)) {
        return null;
      }
      const user = await repo.findUserById(record.userId);
      if (!user || user.status === 'SUSPENDED') {
        return null;
      }
      void repo.touchApiToken(record.id, now).catch(() => undefined); // best-effort
      return toUserContext(user);
    },

    async getUserContext(userId: string): Promise<UserContext | null> {
      const user = await repo.findUserById(userId);
      return user ? toUserContext(user) : null;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
