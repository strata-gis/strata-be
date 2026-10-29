import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

let app: FastifyInstance;
let prisma: Database;
let taskQueue: LocalTaskQueue;
let token = '';
let workspaceId = '';
const expectedWorker = process.env.GIS_WORKER_URL ? 'strata-qgis-headless-3.44.15' : 'local-gis-worker';

const auth = () => ({ authorization: `Bearer ${token}` });
const apiAuth = (apiKey: string) => ({ authorization: `Bearer ${apiKey}` });

beforeAll(async () => {
  const config = { ...createConfig(), AGENT_JOBS_ENABLED: true, GIS_WORKER_ENABLED: true };
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  taskQueue = createLocalTaskQueue(config);
  app = await createApp({ config, prisma, taskQueue });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, gis_worker_runs, public_api_keys, rate_limit_buckets CASCADE');

  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'public-api@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'public-api@example.com' } });
  workspaceId = (await prisma.workspace.create({ data: { ownerId: user.id, fingerprint: 'public-api-test', name: 'Public API test' } })).id;
  await createCreditsService({ repo: createCreditsRepository(prisma), prisma, purchaseUrl: config.CREDITS_PURCHASE_URL })
    .grant({ accountId: (await prisma.account.findUniqueOrThrow({ where: { userId: user.id } })).id, amount: 50, reason: 'public-api-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('public API and GIS worker orchestration', () => {
  it('authenticates GIS runs with scoped API keys and drains the Cloud Tasks worker', async () => {
    const key = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: auth(),
      payload: { name: 'automation', scopes: ['gis:run', 'gis:read'] },
    });
    expect(key.statusCode).toBe(200);
    const apiKey = key.json().token as string;

    const run = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: { ...apiAuth(apiKey), 'idempotency-key': 'gis-run-1' },
      payload: { workspaceId, kind: 'agent:urban_green', maxCredits: 1, payload: { fixture: 'urban-green-v1' } },
    });
    expect(run.statusCode).toBe(200);
    expect(run.json().status).toBe('queued');
    expect(taskQueue.pendingCount()).toBe(1);

    await taskQueue.drain(app);
    const completed = await app.inject({
      method: 'GET',
      url: `/v1/gis-runs/${run.json().id}`,
      headers: apiAuth(apiKey),
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      status: 'completed',
      result: { ok: true, worker: expectedWorker, webhookQueued: false },
    });
  });

  it('enforces scopes, approval queue, sensitive payload rejection, and key revocation', async () => {
    const readOnly = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: auth(),
      payload: { name: 'read-only', scopes: ['gis:read'] },
    });
    expect(readOnly.statusCode).toBe(200);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: apiAuth(readOnly.json().token),
      payload: { workspaceId, kind: 'agent:urban_green', maxCredits: 1, payload: { fixture: 'urban-green-v1' } },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toBe('api_scope_forbidden');

    const sensitive = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: { ...auth(), 'idempotency-key': 'gis-sensitive' },
      payload: { workspaceId, kind: 'agent:urban_green', maxCredits: 1, payload: { geometry: 'POINT(0 0)' } },
    });
    expect(sensitive.statusCode).toBe(400);
    expect(sensitive.json().error).toBe('gis_payload_forbidden');

    const approval = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: { ...auth(), 'idempotency-key': 'gis-approval' },
      payload: { workspaceId, kind: 'agent:data_quality_inspector', maxCredits: 1, requiresApproval: true,
        payload: { fixture: 'data-quality-v1' } },
    });
    expect(approval.statusCode).toBe(200);
    expect(approval.json().status).toBe('approval_required');
    expect(taskQueue.pendingCount()).toBe(0);

    const approved = await app.inject({
      method: 'POST',
      url: `/v1/gis-runs/${approval.json().id}/approve`,
      headers: auth(),
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('queued');
    expect(taskQueue.pendingCount()).toBe(1);
    await taskQueue.drain(app);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/v1/api-keys/${readOnly.json().id}`,
      headers: auth(),
    });
    expect(revoked.statusCode).toBe(200);

    const afterRevoke = await app.inject({
      method: 'GET',
      url: `/v1/gis-runs/${approval.json().id}`,
      headers: apiAuth(readOnly.json().token),
    });
    expect(afterRevoke.statusCode).toBe(401);
  });
});
