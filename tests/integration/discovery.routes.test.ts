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
  comune: 'Bologna',
  territory: 'Emilia-Romagna',
  targetCrs: 'EPSG:25832',
  workflow: 'inquadramento' as const,
  layerTypes: ['boundary'],
  trustedOnly: true,
  bbox: [11.2, 44.4, 11.5, 44.6] as [number, number, number, number],
};

beforeAll(async () => {
  const config = createConfig();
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
      payload: { intent: 'inquadramento urbanistico di Bologna', bbox: [1, 1, 2, 2] },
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

  it('queues a kit, extracts child layers, and returns a ZIP artifact', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}` },
      payload: { brief, agent_mode: 'auto_edit' },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toMatchObject({ format: 'zip' });
    await taskQueue.drain(app);

    const job = await app.inject({
      method: 'GET',
      url: `/v1/discovery/runs/${queued.json().id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(job.statusCode).toBe(200);
    expect(job.json()).toMatchObject({
      status: 'SUCCEEDED',
      artifact: { format: 'ZIP', version: 1 },
      brief: { workflow: 'inquadramento' },
    });
    expect(job.json().layers.length).toBeGreaterThan(0);
    expect(job.json().artifact.downloadUrl).toContain('https://download.example.test/');
    const stored = [...files.values()].find((content) => content[0] === 0x50 && content[1] === 0x4b);
    expect(stored).toBeDefined();
    const report = inspectDiscoveryKit(stored!);
    expect(report.qgisOpenable).toBe(true);
    expect(report.reprojectionRequired).toBe(true);
    expect(report.manifest).toMatchObject({
      workflow: 'inquadramento',
      targetCrs: 'EPSG:25832',
      nativeCrs: 'EPSG:4326',
    });
    expect(report.layers.some((layer) => layer.kind === 'geojson' && layer.featureCount === 1 && layer.geometryType === 'Point')).toBe(true);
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
    expect(incomplete.statusCode).toBe(400);
    expect(incomplete.json().error).toBe('discovery_brief_incomplete');

    const denied = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${freeToken}` },
      payload: { brief, agent_mode: 'auto_edit' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('tool_not_allowed');
  });
});
