import { createDiscoveryRepository } from '../../src/modules/discovery/discovery.repository.js';
import { Readable } from 'node:stream';
import { readZipEntries } from '../../src/core/zip.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import type { ArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';
import { inspectDiscoveryKit } from '../../src/modules/discovery/qgis-kit.js';

let app: FastifyInstance;
let prisma: Database;
let token: string;
let freeToken: string;
let taskQueue: ReturnType<typeof createLocalTaskQueue>;
const files = new Map<string, Buffer>();
const originalPlans = new Map<string, string[]>();

const brief = {
  territory: 'Emilia-Romagna',
  targetCrs: 'EPSG:25832',
  workflow: 'inquadramento' as const,
  layerTypes: ['boundary'],
  trustedOnly: true,
  bbox: [1, 1, 2, 2] as [number, number, number, number],
};

beforeAll(async () => {
  const config = { ...createConfig(), DISCOVERY_ENABLED: true };
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, data_sources, discovery_runs, rate_limit_buckets CASCADE');
  for (const tier of ['FREE', 'PRO'] as const) {
    const plan = await prisma.plan.findUnique({ where: { tier } });
    if (plan) originalPlans.set(tier, plan.allowedTools);
  }
  await prisma.plan.upsert({
    where: { tier: 'PRO' },
    create: {
      tier: 'PRO',
      name: 'Pro',
      allowedModels: ['managed-plan'],
      allowedTools: ['catalog_search', 'discovery_resolve', 'discovery_run', 'datahub_extract'],
    },
    update: { allowedTools: ['catalog_search', 'discovery_resolve', 'discovery_run', 'datahub_extract'] },
  });
  await prisma.plan.upsert({
    where: { tier: 'FREE' },
    create: {
      tier: 'FREE',
      name: 'Free',
      allowedModels: ['managed-plan'],
      allowedTools: ['catalog_search', 'discovery_resolve'],
    },
    update: { allowedTools: ['catalog_search', 'discovery_resolve'] },
  });
  for (const toolName of ['catalog_search', 'discovery_resolve', 'discovery_run', 'datahub_extract']) {
    await prisma.toolPrice.upsert({
      where: { toolName },
      create: { toolName, credits: 1 },
      update: { credits: 1 },
    });
  }
  await prisma.dataSource.create({
    data: {
      slug: 'test-emilia-romagna',
      name: 'Geoportale Emilia-Romagna test',
      kind: 'regional_geoportal',
      territory: 'Emilia-Romagna',
      license: 'CC-BY-4.0',
      attribution: 'Regione Emilia-Romagna',
      trustLevel: 'OFFICIAL',
      endpoints: { create: { protocol: 'WFS', url: 'local-test://emilia-wfs', version: '2.0.0' } },
    },
  });
  taskQueue = createLocalTaskQueue(config);
  const storage: ArtifactStorage = {
    async putStream(path, stream) { const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(Buffer.from(chunk)); files.set(path, Buffer.concat(chunks)); },
    readStream(path) { return Readable.from([files.get(path)!]); },
    async delete(path) { files.delete(path); },
    async put(path, content) { files.set(path, content); },
    async read(path) { return files.get(path)!; },
    async signedUrl(path, expiresAt) {
      return `https://download.example.test/${encodeURIComponent(path)}?expires=${expiresAt.getTime()}`;
    },
  };
  app = await createApp({ config, prisma, taskQueue, artifactStorage: storage });
  const register = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'discovery@example.com', password: 'supersecret123' },
  });
  token = register.json().accessToken;
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'discovery@example.com' }, include: { account: true } });
  await prisma.account.update({ where: { id: user.account!.id }, data: { tier: 'PRO' } });
  await createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: config.CREDITS_PURCHASE_URL,
  }).grant({ accountId: user.account!.id, amount: 200, reason: 'integration-test' });

  const freeRegister = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'discovery-free@example.com', password: 'supersecret123' },
  });
  freeToken = freeRegister.json().accessToken;
});

afterAll(async () => {
  for (const [tier, allowedTools] of originalPlans) {
    await prisma.plan.update({ where: { tier: tier as 'FREE' | 'PRO' }, data: { allowedTools } });
  }
  await app?.close();
  await prisma?.$disconnect();
});

describe('Discovery routes', () => {
  it('publishes the Strata tool and job contracts in OpenAPI', async () => {
    const docs = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(docs.statusCode).toBe(200);
    const spec = docs.json() as { paths: Record<string, unknown> };
    expect(spec.paths['/v1/tools/discovery-resolve']).toBeTruthy();
    expect(spec.paths['/v1/discovery/runs']).toBeTruthy();
    expect(spec.paths['/v1/discovery/runs/{id}']).toBeTruthy();
  });

  it('resolves natural language or asks the existing agent to clarify', async () => {
    const ready = await app.inject({
      method: 'POST',
      url: '/v1/tools/discovery-resolve',
      headers: { authorization: `Bearer ${token}` },
      payload: { intent: 'inquadramento urbanistico di Bologna' },
    });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({
      tool: 'discovery_resolve',
      status: 'ready',
      brief: { comune: 'Bologna', territory: 'Emilia-Romagna', workflow: 'inquadramento' },
    });

    const clarify = await app.inject({
      method: 'POST',
      url: '/v1/tools/discovery-resolve',
      headers: { authorization: `Bearer ${token}` },
      payload: { intent: 'cerca fonti' },
    });
    expect(clarify.statusCode).toBe(200);
    expect(clarify.json().status).toBe('needs_clarification');
    expect(clarify.json().questions.length).toBeGreaterThan(0);
  });

  it('rejects brief-only runs without credits or dispatch', async () => {
    const before = await prisma.creditHold.count();
    const pending = taskQueue.pendingCount();
    const result = await app.inject({ method: 'POST', url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}` }, payload: { brief, agent_mode: 'auto_edit' } });
    expect(result.statusCode).toBe(409);
    expect(result.json().error).toBe('discovery_plan_required');
    expect(await prisma.creditHold.count()).toBe(before);
    expect(taskQueue.pendingCount()).toBe(pending);
  });

  it('creates one preview under concurrent duplicate requests, with explicit gaps and no download', async () => {
    const request = { method: 'POST' as const, url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'preview-race' },
      payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } };
    const results = await Promise.all([app.inject(request), app.inject(request)]);
    expect(results.map((r) => r.statusCode)).toEqual([202, 202]);
    const id = results[0]!.json().id;
    expect(results[1]!.json().id).toBe(id);
    expect(await prisma.discoveryPlan.count()).toBe(1);
    expect(await prisma.discoveryDispatch.count()).toBe(1);
    const changed = await app.inject({ ...request, payload: { ...request.payload, maxCredits: 2 } });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('idempotency_conflict');
    await taskQueue.drain(app);
    const response = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${id}`, headers: { authorization: `Bearer ${token}` } });
    expect(response.json()).toMatchObject({ status: 'SUCCEEDED', coverage: { complete: false, missing: ['basemap'] },
      budget: { maxCredits: 1, creditsCharged: 1 } });
    expect(response.json().candidates).toHaveLength(1);
    expect(response.json().candidates[0]).toMatchObject({ modes: ['file', 'service'], requirements: ['boundary'] });
    expect(await prisma.dataJob.count()).toBe(0);
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } })).status).toBe('SETTLED');
    const outsider = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${id}`, headers: { authorization: `Bearer ${freeToken}` } });
    expect(outsider.statusCode).toBe(404);
  });

  it('delivers the approved subset once under duplicate task delivery and preserves partial project coverage', async () => {
    const plan = await prisma.discoveryPlan.findFirstOrThrow({ include: { candidates: true } });
    const request = { method: 'POST' as const, url: '/v1/discovery/runs', headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'selected-run' },
      payload: { planId: plan.id, planVersion: plan.version, selection: [{ candidateId: plan.candidates[0]!.id, mode: 'file' }], maxCredits: 2, agent_mode: 'auto_edit' } };
    const created = await app.inject(request);
    expect(created.statusCode, created.body).toBe(202);
    const id = created.json().id;
    expect((await app.inject(request)).json().id).toBe(id);
    const step = await prisma.discoveryStep.findFirstOrThrow({ where: { runId: id, key: 'execute' } });
    const task = { method: 'POST' as const, url: '/internal/tasks/discovery-step',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET }, payload: { stepId: step.id } };
    const deliveries = await Promise.all([app.inject(task), app.inject(task)]);
    expect(deliveries.map((r) => r.statusCode)).toEqual([200, 200]);
    await taskQueue.drain(app);
    const response = await app.inject({ method: 'GET', url: `/v1/discovery/runs/${id}`, headers: { authorization: `Bearer ${token}` } });
    expect(response.json()).toMatchObject({ status: 'SUCCEEDED', phase: 'complete', coverage: { complete: false, missing: ['basemap'] },
      artifact: { format: 'ZIP' }, budget: { maxCredits: 2, creditsCharged: 1 } });
    const run = await prisma.discoveryRun.findUniqueOrThrow({ where: { id } });
    expect(await prisma.creditLedger.count({ where: { refId: id, type: 'DEBIT' } })).toBe(1);
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: run.creditHoldId! } })).status).toBe('SETTLED');
    const entries = readZipEntries(files.get(run.storagePath!)!);
    const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json')!.data.toString());
    expect(manifest).toMatchObject({ schemaVersion: 'strata-discovery/1', layerCount: 1, rasterClipPerformed: false, reprojectionPerformed: false,
      layers: [{ mode: 'file', nativeCrs: 'EPSG:4326', featureCount: 1 }] });
    expect(await prisma.discoveryObject.count({ where: { runId: id, kind: 'temporary', deletedAt: null } })).toBe(0);
    await expect(prisma.discoveryRun.update({ where: { id }, data: { selection: [] } })).rejects.toThrow(/immutable/u);
  });

  it('cancels a queued search idempotently and settles its hold before returning CANCELLED', async () => {
    const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'cancel-preview' }, payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
    expect(created.statusCode, created.body).toBe(202);
    const id = created.json().id;
    const cancel = { method: 'POST' as const, url: `/v1/discovery/plans/${id}/cancel`, headers: { authorization: `Bearer ${token}` } };
    const responses = await Promise.all([app.inject(cancel), app.inject(cancel)]);
    for (const response of responses) expect(response.json()).toMatchObject({ id, status: 'CANCELLED', cancelRequested: true });
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    const hold = await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } });
    expect(hold.status).toBe('SETTLED');
    expect(hold.settledTokens).toBe(0);
    await taskQueue.drain(app);
    expect(await prisma.discoveryCandidate.count({ where: { planId: id } })).toBe(0);
  });

  it('recovers an expired worker lease without repeating its reservation or charge', async () => {
    const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'recover-preview' }, payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
    const id = created.json().id;
    const repo = createDiscoveryRepository(prisma);
    const step = await prisma.discoveryStep.findFirstOrThrow({ where: { planId: id, key: 'search' } });
    const lease = (await repo.claimStep(step.id))!;
    await repo.beginPlanOperation(id, step.id, lease, 'registry', 'registry', {}, 1);
    await prisma.discoveryStep.update({ where: { id: step.id }, data: { leaseUntil: new Date(Date.now() - 1) } });
    const reconcile = { method: 'POST' as const, url: '/internal/tasks/discovery-reconcile',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET }, payload: {} };
    expect((await app.inject(reconcile)).statusCode).toBe(200);
    expect((await prisma.discoveryDispatch.findUniqueOrThrow({ where: { stepId: step.id } })).generation).toBe(1);
    await prisma.discoveryDispatch.update({ where: { stepId: step.id }, data: { nextAttemptAt: new Date(0) } });
    await app.inject(reconcile);
    await taskQueue.drain(app);
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    expect(plan).toMatchObject({ status: 'SUCCEEDED', spentCredits: 1 });
    expect((await prisma.discoveryStep.findUniqueOrThrow({ where: { id: step.id } })).attempts).toBe(2);
    expect(await prisma.creditLedger.count({ where: { refId: id, type: 'DEBIT' } })).toBe(1);
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } })).status).toBe('SETTLED');
  });

  it('searches the registry with territory without changing CatalogSearchItem shape', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/tools/catalog-search',
      headers: { authorization: `Bearer ${token}` },
      payload: { query: 'Geoportale', territory: 'Emilia-Romagna', bbox: [11.2, 44.4, 11.5, 44.6], limit: 5 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ tool: 'catalog_search' });
    expect(response.json().items[0]).toMatchObject({
      title: 'Geoportale Emilia-Romagna test',
      trustLevel: 'official',
      registryFirst: true,
    });
    expect(response.json().items[0]).toHaveProperty('endpointId');
    expect(response.json().items[0]).toHaveProperty('reason');
  });

  it('rejects an incomplete brief and FREE discovery_run', async () => {
    const incomplete = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        brief: { targetCrs: 'EPSG:25832', workflow: 'inquadramento', layerTypes: [], trustedOnly: true },
        agent_mode: 'auto_edit',
      },
    });
    expect(incomplete.statusCode).toBe(409);
    expect(incomplete.json().error).toBe('discovery_plan_required');

    const denied = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${freeToken}`, 'idempotency-key': 'free-run' },
      payload: { planId: 'missing-plan', maxCredits: 1, agent_mode: 'auto_edit' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('tool_not_allowed');
  });
});
