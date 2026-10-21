import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function registerUser(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  return res.json().accessToken;
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('model catalog', () => {
  it('lists the public catalog without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/models' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBeGreaterThan(0);
  });
});

describe('model preferences', () => {
  it('defaults every catalog model to enabled', async () => {
    const token = await registerUser('model-prefs-a@example.com');
    const res = await app.inject({ method: 'GET', url: '/v1/models/preferences', headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((item: { enabled: boolean }) => item.enabled)).toBe(true);
  });

  it('persists a disabled preference and reflects it on the next fetch', async () => {
    const token = await registerUser('model-prefs-b@example.com');
    const modelId = 'anthropic/claude-haiku-5.5';
    const put = await app.inject({
      method: 'PUT',
      url: `/v1/models/preferences/${encodeURIComponent(modelId)}`,
      headers: auth(token),
      payload: { enabled: false },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ modelId, enabled: false });

    const list = await app.inject({ method: 'GET', url: '/v1/models/preferences', headers: auth(token) });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toContainEqual({ modelId, enabled: false });
  });

  it('accepts encoded model ids that contain provider slashes', async () => {
    const token = await registerUser('model-prefs-slash@example.com');
    const modelId = 'anthropic/claude-sonnet-5.5';
    const put = await app.inject({
      method: 'PUT',
      url: `/v1/models/preferences/${encodeURIComponent(modelId)}`,
      headers: auth(token),
      payload: { enabled: false },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ modelId, enabled: false });

    const list = await app.inject({ method: 'GET', url: '/v1/models/preferences', headers: auth(token) });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toContainEqual({ modelId, enabled: false });
  });

  it('rejects an unknown model id with 404', async () => {
    const token = await registerUser('model-prefs-c@example.com');
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/models/preferences/not-a-real-model',
      headers: auth(token),
      payload: { enabled: false },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('unknown_model');
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/models/preferences' });
    expect(res.statusCode).toBe(401);
  });
});
