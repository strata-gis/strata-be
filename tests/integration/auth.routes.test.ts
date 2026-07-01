import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { hashToken } from '../../src/core/tokens.js';

/**
 * Realistic integration: boots the real Fastify app against the Dockerized strata_test database
 * (env from .env.test via the test:integration script). Run `npm run db:up` and
 * `npm run migrate:test` first. Uses fastify.inject() — no network sockets.
 */
let app: FastifyInstance;
let prisma: Database;

const credentials = { email: 'integration@example.com', password: 'supersecret123' };

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) {
    throw new Error(`Refusing to run integration tests with NODE_ENV=${config.NODE_ENV} (expected test)`);
  }
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('health', () => {
  it('reports readiness with DB and task queue configured', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ready', checks: { database: true, taskQueue: true } });
  });
});

describe('auth + account flow', () => {
  let accessToken = '';
  let refreshToken = '';
  let opaqueToken = '';
  let opaqueTokenId = '';

  it('registers and returns a token bundle', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: credentials });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    expect(typeof body.accessToken).toBe('string');
    expect(typeof body.refreshToken).toBe('string');
    accessToken = body.accessToken;
    refreshToken = body.refreshToken;
  });

  it('rejects a duplicate registration with 409', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: credentials });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('email_taken');
  });

  it('rejects an invalid email with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: 'not-an-email', password: 'supersecret123' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns the user via /me with the JWT access token', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ email: credentials.email, tier: 'FREE', status: 'ACTIVE' });
  });

  it('mints an opaque API token and authenticates with it', async () => {
    const mint = await app.inject({
      method: 'POST',
      url: '/v1/auth/token',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { name: 'desktop' },
    });
    expect(mint.statusCode).toBe(201);
    const minted = mint.json();
    expect(minted.token).toMatch(/^strata_/);
    expect(minted.name).toBe('desktop');
    opaqueToken = minted.token;
    opaqueTokenId = minted.id;

    const me = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${opaqueToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe(credentials.email);
  });

  it('rejects missing and invalid tokens with 401 (shared envelope)', async () => {
    const missing = await app.inject({ method: 'GET', url: '/v1/auth/me' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toMatchObject({ error: 'missing_token', statusCode: 401 });

    const bad = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: 'Bearer strata_not_a_real_token' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('reads and updates the account profile', async () => {
    const get = await app.inject({
      method: 'GET',
      url: '/v1/account/profile',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ email: credentials.email, displayName: null, tier: 'FREE' });

    const patch = await app.inject({
      method: 'PATCH',
      url: '/v1/account/profile',
      headers: { authorization: `Bearer ${opaqueToken}` },
      payload: { displayName: 'Francesco' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().displayName).toBe('Francesco');
  });

  it('lists sessions and revokes a specific refresh-token session', async () => {
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: credentials });
    expect(login.statusCode).toBe(200);
    const loginRefreshToken = login.json().refreshToken as string;

    const session = await prisma.session.findUnique({
      where: { refreshTokenHash: hashToken(loginRefreshToken) },
    });
    expect(session).not.toBeNull();

    const list = await app.inject({
      method: 'GET',
      url: '/v1/auth/sessions',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().sessions.some((item: { id: string }) => item.id === session!.id)).toBe(true);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/v1/auth/sessions/${session!.id}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toEqual({ success: true });

    const reuse = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: loginRefreshToken },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it('lists and revokes opaque desktop tokens without exposing token hashes', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/v1/auth/tokens',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(list.statusCode).toBe(200);
    const tokens = list.json().tokens as Array<{ id: string; token?: string; tokenHash?: string }>;
    expect(tokens.some((token) => token.id === opaqueTokenId)).toBe(true);
    expect(tokens.every((token) => token.token === undefined && token.tokenHash === undefined)).toBe(true);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/v1/auth/tokens/${opaqueTokenId}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(revoked.statusCode).toBe(200);

    const me = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${opaqueToken}` },
    });
    expect(me.statusCode).toBe(401);
  });

  it('rotates the refresh token and invalidates the old one', async () => {
    const refreshed = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const next = refreshed.json();
    expect(next.refreshToken).not.toBe(refreshToken);

    const reuse = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it('logs in with valid credentials and rejects a wrong password', async () => {
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: credentials });
    expect(ok.statusCode).toBe(200);

    const bad = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: credentials.email, password: 'wrongbutlongenough' },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error).toBe('invalid_credentials');
  });

  it('rate limits sensitive auth routes using Postgres buckets', async () => {
    await prisma.rateLimitBucket.deleteMany();
    for (let i = 0; i < 10; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: `missing-${i}@example.com`, password: 'wrongbutlongenough' },
      });
      expect(res.statusCode).toBe(401);
    }
    const limited = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'missing-11@example.com', password: 'wrongbutlongenough' },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('rate_limited');
  });

  it('revokes all refresh-token sessions for the authenticated user', async () => {
    await prisma.rateLimitBucket.deleteMany();
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: credentials });
    expect(login.statusCode).toBe(200);
    const body = login.json();

    const revoked = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout-all',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(revoked.statusCode).toBe(200);

    const refresh = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: body.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
  });
});
