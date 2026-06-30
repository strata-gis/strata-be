import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createOAuthService } from '../../src/modules/auth/oauth.service.js';
import type { OAuthRegistry, OAuthIdentityClaims } from '../../src/modules/auth/oauth.providers.js';

/** In-memory auth repository boundary for OAuth identity resolution. */
function makeFakeRepo() {
  const usersByEmail = new Map<string, { id: string }>();
  const identities = new Map<string, { userId: string }>();
  const states = new Map<string, { provider: string; codeVerifier: string; expiresAt: Date; consumedAt: Date | null }>();
  let seq = 0;
  const key = (provider: string, subject: string) => `${provider}:${subject}`;
  return {
    async findOAuthIdentity(provider: string, subject: string) {
      return identities.get(key(provider, subject)) ?? null;
    },
    async createOAuthIdentity(input: { userId: string; provider: string; subject: string }) {
      identities.set(key(input.provider, input.subject), { userId: input.userId });
      return null as never;
    },
    async findUserByEmail(email: string) {
      return usersByEmail.get(email) ?? null;
    },
    async createOAuthUserWithAccount(input: { email: string; provider: string; subject: string }) {
      const user = { id: `user_${++seq}` };
      usersByEmail.set(input.email, user);
      identities.set(key(input.provider, input.subject), { userId: user.id });
      return user;
    },
    async createOAuthState(input: { stateHash: string; provider: string; codeVerifier: string; expiresAt: Date }) {
      states.set(input.stateHash, { ...input, consumedAt: null });
      return null as never;
    },
    async consumeOAuthState(stateHash: string, now: Date) {
      const state = states.get(stateHash);
      if (!state || state.consumedAt || state.expiresAt <= now) return null;
      state.consumedAt = now;
      return state;
    },
    _usersByEmail: usersByEmail,
    _identities: identities,
    _states: states,
  };
}

const mintingAuthService = {
  async mintApiToken(userId: string, name?: string) {
    return { id: `tok_${userId}`, token: `strata_${userId}`, tokenPrefix: 'strata_xxxxxx', name: name ?? null };
  },
};

function makeRegistry(claims: OAuthIdentityClaims): OAuthRegistry {
  const flow = {
    usesPkce: true,
    authorizationUrl: ({ state }: { state: string; codeVerifier: string }) =>
      new URL(`https://provider.test/authorize?state=${state}`),
    validate: async () => claims,
  };
  return { google: flow, apple: flow };
}

function makeService(overrides?: { claims?: OAuthIdentityClaims; registry?: OAuthRegistry }) {
  const repo = makeFakeRepo();
  const claims = overrides?.claims ?? { subject: 'sub-1', email: 'new@example.com', emailVerified: true };
  const registry = overrides?.registry ?? makeRegistry(claims);
  const service = createOAuthService({
    authService: mintingAuthService,
    repo: repo as never,
    registry,
  });
  return { service, repo };
}

describe('oauth.service', () => {
  it('start() stores state in the repository and returns the authorization URL', async () => {
    const { service, repo } = makeService();
    const url = await service.start('google');
    expect(url).toContain('https://provider.test/authorize?state=');
    expect(repo._states.size).toBe(1);
    const storedValue = [...repo._states.values()][0]!;
    expect(storedValue.provider).toBe('GOOGLE');
  });

  it('handleCallback() creates an OAuth-only user and mints a token (new email)', async () => {
    const { service } = makeService();
    const url = await service.start('google');
    const state = new URL(url).searchParams.get('state')!;
    const result = await service.handleCallback('google', { code: 'auth-code', state });
    expect(result.email).toBe('new@example.com');
    expect(result.token).toMatch(/^strata_/);
  });

  it('handleCallback() links the identity to an existing user with the same email', async () => {
    const claims = { subject: 'sub-link', email: 'existing@example.com', emailVerified: true };
    const { service, repo } = makeService({ claims });
    repo._usersByEmail.set('existing@example.com', { id: 'user_existing' });
    const url = await service.start('apple');
    const state = new URL(url).searchParams.get('state')!;
    const result = await service.handleCallback('apple', { code: 'auth-code', state });
    expect(result.token).toBe('strata_user_existing');
    expect(repo._identities.get('APPLE:sub-link')?.userId).toBe('user_existing');
  });

  it('handleCallback() returns the user behind an already-linked identity', async () => {
    const claims = { subject: 'sub-known', email: 'known@example.com', emailVerified: true };
    const { service, repo } = makeService({ claims });
    repo._identities.set('GOOGLE:sub-known', { userId: 'user_known' });
    const url = await service.start('google');
    const state = new URL(url).searchParams.get('state')!;
    const result = await service.handleCallback('google', { code: 'auth-code', state });
    expect(result.token).toBe('strata_user_known');
  });

  it('rejects a missing/expired state with 400', async () => {
    const { service } = makeService();
    await expect(service.handleCallback('google', { code: 'x', state: 'nope' })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 400 && e.code === 'oauth_state_invalid',
    );
  });

  it('rejects an unverified email with 400', async () => {
    const claims = { subject: 'sub-unv', email: 'unv@example.com', emailVerified: false };
    const { service } = makeService({ claims });
    const url = await service.start('google');
    const state = new URL(url).searchParams.get('state')!;
    await expect(service.handleCallback('google', { code: 'x', state })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.code === 'oauth_email_unverified',
    );
  });

  it('rejects a provider-denied callback', async () => {
    const { service } = makeService();
    await expect(service.handleCallback('google', { error: 'access_denied' })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.code === 'oauth_denied',
    );
  });

  it('rejects an unconfigured provider', async () => {
    const { service } = makeService({ registry: { google: null, apple: null } });
    await expect(service.start('google')).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.code === 'provider_not_configured',
    );
  });
});
