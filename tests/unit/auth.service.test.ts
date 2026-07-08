import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { hashToken } from '../../src/core/tokens.js';
import { createAuthService } from '../../src/modules/auth/auth.service.js';
import type { AuthRepository } from '../../src/modules/auth/auth.repository.js';

/**
 * In-memory fake of the repository boundary — unit tests never touch a real database.
 * Returns the minimal shapes the service reads (user.account.tier, status, session/token flags).
 */
function makeFakeRepo() {
  const users = new Map<string, any>();
  const usersByEmail = new Map<string, any>();
  const sessions = new Map<string, any>();
  const apiTokens = new Map<string, any>();
  let seq = 0;
  const id = (p: string) => `${p}_${++seq}`;

  const repo = {
    async findUserByEmail(email: string) {
      return usersByEmail.get(email) ?? null;
    },
    async findUserById(uid: string) {
      return users.get(uid) ?? null;
    },
    async createUserWithAccount(input: { email: string; passwordHash: string }) {
      const userId = id('user');
      const user = {
        id: userId,
        email: input.email,
        passwordHash: input.passwordHash,
        status: 'ACTIVE',
        account: { id: id('acct'), userId, displayName: null, tier: 'FREE' },
      };
      users.set(userId, user);
      usersByEmail.set(input.email, user);
      return user;
    },
    async createSession(input: any) {
      const session = { id: id('sess'), revokedAt: null, ...input };
      sessions.set(input.refreshTokenHash, session);
      return session;
    },
    async findSessionByHash(hash: string) {
      return sessions.get(hash) ?? null;
    },
    async revokeSession(sid: string, when: Date) {
      for (const s of sessions.values()) {
        if (s.id === sid) s.revokedAt = when;
      }
      return null as any;
    },
    async createApiToken(input: any) {
      const token = { id: id('tok'), name: input.name ?? null, revokedAt: null, expiresAt: null, ...input };
      apiTokens.set(input.tokenHash, token);
      return token;
    },
    async findApiTokenByHash(hash: string) {
      return apiTokens.get(hash) ?? null;
    },
    async touchApiToken() {
      return null as any;
    },
  };
  return repo as unknown as AuthRepository;
}

const config = { ACCESS_TOKEN_TTL: 900, REFRESH_TOKEN_TTL: 3600 };
const signAccessToken = (p: { sub: string }) => `jwt.${p.sub}`;

/** Records the account ids the starter grant was fired for, so tests can assert it ran once. */
function makeFakeCredits() {
  const starterGrants: string[] = [];
  return {
    starterGrants,
    service: {
      async grantSignupStarter(accountId: string) {
        starterGrants.push(accountId);
        return true;
      },
    },
  };
}

function makeService() {
  const credits = makeFakeCredits();
  const service = createAuthService({ repo: makeFakeRepo(), config, signAccessToken, creditsService: credits.service });
  return { service, credits };
}

describe('auth.service', () => {
  it('registers a user, issues tokens, and grants the signup starter once', async () => {
    const { service, credits } = makeService();
    const { tokens, user } = await service.register({ email: 'A@Example.com ', password: 'supersecret' });
    expect(user.email).toBe('a@example.com'); // normalized
    expect(user.tier).toBe('FREE');
    expect(tokens.tokenType).toBe('Bearer');
    expect(tokens.expiresIn).toBe(900);
    expect(tokens.accessToken).toContain('jwt.');
    expect(tokens.refreshToken).toBeTruthy();
    expect(credits.starterGrants).toHaveLength(1); // free credits granted at signup
  });

  it('rejects duplicate email with a 409 AppError', async () => {
    const { service } = makeService();
    await service.register({ email: 'dup@example.com', password: 'supersecret' });
    await expect(service.register({ email: 'dup@example.com', password: 'supersecret' })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 409 && e.code === 'email_taken',
    );
  });

  it('logs in with correct password and rejects wrong password', async () => {
    const { service } = makeService();
    await service.register({ email: 'login@example.com', password: 'supersecret' });
    const ok = await service.login({ email: 'login@example.com', password: 'supersecret' });
    expect(ok.tokens.accessToken).toBeTruthy();

    await expect(service.login({ email: 'login@example.com', password: 'wrongpassword' })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 401 && e.code === 'invalid_credentials',
    );
  });

  it('rotates the refresh token (old one becomes invalid)', async () => {
    const { service } = makeService();
    const { tokens } = await service.register({ email: 'rot@example.com', password: 'supersecret' });
    const refreshed = await service.refresh(tokens.refreshToken);
    expect(refreshed.tokens.refreshToken).not.toBe(tokens.refreshToken);
    await expect(service.refresh(tokens.refreshToken)).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 401,
    );
  });

  it('mints and authenticates an opaque API token; rejects unknown tokens', async () => {
    const { service } = makeService();
    const { user } = await service.register({ email: 'tok@example.com', password: 'supersecret' });
    const minted = await service.mintApiToken(user.id, 'desktop');
    expect(minted.token).toMatch(/^strata_/);
    expect(minted.tokenPrefix).toBe(minted.token.slice(0, 14));

    const ctx = await service.authenticateApiToken(minted.token);
    expect(ctx?.id).toBe(user.id);
    expect(await service.authenticateApiToken('strata_unknown')).toBeNull();
    // sanity: hashing is one-way and stable
    expect(hashToken(minted.token)).toBe(hashToken(minted.token));
  });
});
