import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService, type CreditsService } from '../../src/modules/credits/credits.service.js';

let app: FastifyInstance;
let prisma: Database;
let credits: CreditsService;
let token = '';
let userId = '';
let accountId = '';

const auth = () => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  credits = createCreditsService({ repo: createCreditsRepository(prisma), prisma });
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE users, events, organizations, agent_presets, rate_limit_buckets CASCADE',
  );
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'managed@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUnique({ where: { email: 'managed@example.com' }, include: { account: true } });
  userId = user!.id;
  accountId = user!.account!.id;
  await credits.grant({ accountId, amount: 1000, reason: 'managed-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('B2 managed gateway + catalog + events', () => {
  it('lists models and streams a managed completion with credit settlement', async () => {
    const models = await app.inject({ method: 'GET', url: '/v1/models' });
    expect(models.statusCode).toBe(200);
    expect(models.json().items.map((item: { id: string }) => item.id)).toContain('managed-plan');

    const before = await credits.getBalance(userId);
    const chat = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'Summarize layers' }] },
    });
    expect(chat.statusCode).toBe(200);
    expect(chat.body).toContain('content_block_delta');
    expect(chat.body).toContain('message_delta');
    const after = await credits.getBalance(userId);
    expect(after.available).toBeLessThan(before.available);
  });

  it('accepts metadata-only events and rejects content-bearing events', async () => {
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: { events: [{ type: 'chat_request', model: 'managed-plan', tokens: 12 }] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ accepted: 1 });

    const bad = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: { events: [{ type: 'bad', metadata: { prompt: 'secret' } }] },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('B3/B4 workspaces and cloud index', () => {
  let workspaceId = '';

  it('registers a workspace and syncs session metadata only', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/v1/workspaces',
      headers: auth(),
      payload: { fingerprint: 'abc123', name: 'Demo project', settings: { indexMode: 'cloud' } },
    });
    expect(created.statusCode).toBe(200);
    workspaceId = created.json().id;

    const sessions = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions`,
      headers: auth(),
      payload: { sessions: [{ id: 's1', title: 'Review', agent: 'reviewer', messageCount: 2 }] },
    });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json().items[0]).toMatchObject({ id: 's1', title: 'Review' });
  });

  it('embeds, indexes, searches, and rejects geometry payloads', async () => {
    const embeddings = await app.inject({
      method: 'POST',
      url: '/v1/embeddings',
      headers: auth(),
      payload: { texts: ['roads metadata'], role: 'passage' },
    });
    expect(embeddings.statusCode).toBe(200);
    expect(embeddings.json().dimension).toBe(384);
    expect(embeddings.json().embeddings[0]).toHaveLength(384);

    const chunk = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/chunks`,
      headers: auth(),
      payload: { chunks: [{ sourceType: 'layer', layerId: 'roads', chunkIndex: 0, text: 'roads metadata' }] },
    });
    expect(chunk.statusCode).toBe(200);
    expect(chunk.json().upserted).toBe(1);

    const status = await app.inject({ method: 'GET', url: `/v1/index/${workspaceId}/status`, headers: auth() });
    expect(status.json()).toMatchObject({ chunks: 1, dimension: 384 });

    const search = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/search`,
      headers: auth(),
      payload: { query: 'roads' },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().items[0].source_type).toBe('layer');

    const forbidden = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/chunks`,
      headers: auth(),
      payload: { chunks: [{ sourceType: 'layer', geometry: 'POINT(0 0)' }] },
    });
    expect(forbidden.statusCode).toBe(400);
  });
});

describe('B5-B7 agents, enterprise, public API', () => {
  it('serves agent policy and stores metadata-only audit events', async () => {
    const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
    expect(policy.statusCode).toBe(200);
    expect(policy.json().allowedModels).toContain('managed-plan');

    const audit = await app.inject({
      method: 'POST',
      url: '/v1/audit',
      headers: auth(),
      payload: { type: 'tool_used', toolName: 'search_workspace', outcome: 'ok' },
    });
    expect(audit.statusCode).toBe(200);

    const bad = await app.inject({
      method: 'POST',
      url: '/v1/audit',
      headers: auth(),
      payload: { type: 'bad', metadata: { response: 'secret' } },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('creates orgs, API keys, and queued GIS runs', async () => {
    const org = await app.inject({
      method: 'POST',
      url: '/v1/orgs',
      headers: auth(),
      payload: { name: 'Team Strata', policy: { dataResidency: 'EU' } },
    });
    expect(org.statusCode).toBe(200);
    const orgId = org.json().id;

    const policy = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/policy`,
      headers: auth(),
      payload: { policy: { remoteEmbeddings: false } },
    });
    expect(policy.statusCode).toBe(200);

    const key = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: auth(),
      payload: { name: 'ci', scopes: ['gis:run'] },
    });
    expect(key.statusCode).toBe(200);
    expect(key.json().token).toMatch(/^strata_pk_/);

    const run = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: auth(),
      payload: { kind: 'headless-agent', payload: { workspaceId: 'abc123' } },
    });
    expect(run.statusCode).toBe(200);
    expect(run.json().status).toBe('queued');
  });
});
