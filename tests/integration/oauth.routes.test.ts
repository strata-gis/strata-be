import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { OAuthFlow, OAuthIdentityClaims, OAuthRegistry } from '../../src/modules/auth/oauth.providers.js';

/**
 * Boots the real app against the strata_test database with a FAKE OAuth registry injected,
 * so the flow runs end-to-end (state in Postgres, identity upsert, token mint, paste page) without
 * ever calling Google/Apple. Verifies the desktop acceptance: the callback yields a session token
 * that authenticates /v1/auth/me, and OAuthIdentity rows are created for both providers.
 */
let app: FastifyInstance;
let prisma: Database;

const makeFlow = (claims: OAuthIdentityClaims): OAuthFlow => ({
  usesPkce: true,
  authorizationUrl: ({ state }) => new URL(`https://provider.test/authorize?state=${state}`),
  validate: async () => claims,
});

const fakeRegistry: OAuthRegistry = {
  google: makeFlow({ subject: 'g-sub', email: 'google.user@example.com', emailVerified: true }),
  apple: makeFlow({ subject: 'a-sub', email: 'apple.user@example.com', emailVerified: true }),
};

const tokenFromHtml = (html: string): string => {
  const match = html.match(/strata_[A-Za-z0-9_-]+/);
  if (!match) throw new Error('no token in page');
  return match[0];
};

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) {
    throw new Error(`Refusing to run integration tests with NODE_ENV=${config.NODE_ENV} (expected test)`);
  }
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, oauthRegistry: fakeRegistry });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, oauth_states, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function runFlow(provider: 'google' | 'apple', callback: (state: string) => Promise<string>): Promise<string> {
  const start = await app.inject({ method: 'GET', url: `/v1/auth/oauth/${provider}` });
  expect(start.statusCode).toBe(302);
  const location = start.headers.location as string;
  const state = new URL(location).searchParams.get('state');
  expect(state).toBeTruthy();
  return callback(state!);
}

describe('oauth routes', () => {
  it('completes the Google flow (GET callback) and authenticates /me', async () => {
    const token = await runFlow('google', async (state) => {
      const cb = await app.inject({
        method: 'GET',
        url: `/v1/auth/oauth/google/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      });
      expect(cb.statusCode).toBe(200);
      expect(cb.headers['content-type']).toContain('text/html');
      return tokenFromHtml(cb.body);
    });

    const me = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: 'google.user@example.com', tier: 'FREE' });
  });

  it('completes the Apple flow (POST form_post callback)', async () => {
    const token = await runFlow('apple', async (state) => {
      const cb = await app.inject({
        method: 'POST',
        url: '/v1/auth/oauth/apple/callback',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `code=fake-code&state=${encodeURIComponent(state)}`,
      });
      expect(cb.statusCode).toBe(200);
      return tokenFromHtml(cb.body);
    });
    expect(token).toMatch(/^strata_/);
  });

  it('creates an OAuthIdentity row for each provider', async () => {
    const google = await prisma.oAuthIdentity.findUnique({
      where: { provider_subject: { provider: 'GOOGLE', subject: 'g-sub' } },
    });
    const apple = await prisma.oAuthIdentity.findUnique({
      where: { provider_subject: { provider: 'APPLE', subject: 'a-sub' } },
    });
    expect(google).not.toBeNull();
    expect(apple).not.toBeNull();
  });

  it('rejects a callback with an unknown state (400)', async () => {
    const cb = await app.inject({
      method: 'GET',
      url: '/v1/auth/oauth/google/callback?code=fake&state=unknown-state',
    });
    expect(cb.statusCode).toBe(400);
    expect(cb.json().error).toBe('oauth_state_invalid');
  });

  it('rejects OAuth state replay after a successful callback', async () => {
    const start = await app.inject({ method: 'GET', url: '/v1/auth/oauth/google' });
    expect(start.statusCode).toBe(302);
    const state = new URL(start.headers.location as string).searchParams.get('state');
    expect(state).toBeTruthy();

    const first = await app.inject({
      method: 'GET',
      url: `/v1/auth/oauth/google/callback?code=fake-code&state=${encodeURIComponent(state!)}`,
    });
    expect(first.statusCode).toBe(200);

    const replay = await app.inject({
      method: 'GET',
      url: `/v1/auth/oauth/google/callback?code=fake-code&state=${encodeURIComponent(state!)}`,
    });
    expect(replay.statusCode).toBe(400);
    expect(replay.json().error).toBe('oauth_state_invalid');
  });

  it('rejects an unsupported provider with a validation error', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/auth/oauth/twitter' });
    expect(res.statusCode).toBe(400);
  });
});
