import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import type { ArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';

let app: FastifyInstance;
let prisma: Database;
let token: string;
let endpointId: string;
const files = new Map<string, Buffer>();
const originalPlans = new Map<string, string[]>();

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, data_sources, rate_limit_buckets CASCADE');
  for (const tier of ['FREE', 'PRO'] as const) {
    const plan = await prisma.plan.findUnique({ where: { tier } });
    if (plan) originalPlans.set(tier, plan.allowedTools);
  }
  await prisma.plan.upsert({
    where: { tier: 'PRO' },
    create: {
      tier: 'PRO', name: 'Pro', allowedModels: [], allowedTools: ['catalog_search', 'datahub_extract'],
    },
    update: { allowedTools: ['catalog_search', 'datahub_extract'] },
  });
  await prisma.plan.upsert({
    where: { tier: 'FREE' },
    create: { tier: 'FREE', name: 'Free', allowedModels: [], allowedTools: ['catalog_search'] },
    update: { allowedTools: ['catalog_search'] },
  });
  await prisma.toolPrice.upsert({
    where: { toolName: 'catalog_search' },
    create: { toolName: 'catalog_search', credits: 1 },
    update: { credits: 1 },
  });
  await prisma.toolPrice.upsert({
    where: { toolName: 'datahub_extract' },
    create: { toolName: 'datahub_extract', credits: 1 },
    update: { credits: 1 },
  });
  const source = await prisma.dataSource.create({
    data: {
      slug: 'test-lombardia',
      name: 'Geoportale Lombardia test',
      kind: 'regional_geoportal',
      territory: 'Lombardia',
      license: 'IODL-2.0',
      attribution: 'Regione Lombardia',
      trustLevel: 'OFFICIAL',
      endpoints: { create: { protocol: 'WFS', url: 'local-test://lombardia-wfs', version: '2.0.0' } },
    },
    include: { endpoints: true },
  });
  endpointId = source.endpoints[0]!.id;
  const taskQueue = createLocalTaskQueue(config);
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
    payload: { email: 'datahub@example.com', password: 'supersecret123' },
  });
  token = register.json().accessToken;
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'datahub@example.com' }, include: { account: true } });
  await prisma.account.update({ where: { id: user.account!.id }, data: { tier: 'PRO' } });
  await createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: config.CREDITS_PURCHASE_URL,
  }).grant({ accountId: user.account!.id, amount: 100, reason: 'integration-test' });
});

afterAll(async () => {
  for (const [tier, allowedTools] of originalPlans) {
    await prisma.plan.update({ where: { tier: tier as 'FREE' | 'PRO' }, data: { allowedTools } });
  }
  await app?.close();
  await prisma?.$disconnect();
});

describe('Data Hub routes', () => {
  it('searches the curated registry before web fallback', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/datahub/search',
      headers: { authorization: `Bearer ${token}` },
      payload: { query: 'Lombardia', limit: 1 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({
      title: 'Geoportale Lombardia test',
      trustLevel: 'official',
      registryFirst: true,
      endpointId,
    });

    const toolResponse = await app.inject({
      method: 'POST',
      url: '/v1/tools/catalog-search',
      headers: { authorization: `Bearer ${token}` },
      payload: { query: 'Lombardia', limit: 1 },
    });
    expect(toolResponse.statusCode).toBe(200);
    expect(toolResponse.json().items[0]).toMatchObject({
      title: 'Geoportale Lombardia test',
      registryFirst: true,
    });

    const planned = await app.inject({
      method: 'POST',
      url: '/v1/datahub/search',
      headers: { authorization: `Bearer ${token}` },
      payload: { query: 'Lombardia', agent_mode: 'plan' },
    });
    expect(planned.statusCode).toBe(403);
    expect(planned.json().error).toBe('agent_mode_forbids_tools');
  });

  it('queues and processes a deterministic WFS GeoJSON extraction', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: { endpointId, typeName: 'boundaries', bbox: [9, 45, 10, 46], format: 'geojson' },
    });
    expect(queued.statusCode).toBe(202);
    // Process through the authenticated internal route, matching the Cloud Tasks payload contract.
    const task = await app.inject({
      method: 'POST',
      url: '/internal/tasks/datahub-extract',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: queued.json().id, typeName: 'boundaries' },
    });
    expect(task.statusCode).toBe(200);

    const job = await app.inject({
      method: 'GET',
      url: `/v1/datahub/jobs/${queued.json().id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(job.statusCode).toBe(200);
    expect(job.json()).toMatchObject({
      status: 'SUCCEEDED',
      artifact: { format: 'GEOJSON', version: 1 },
      provenance: {
        endpointId,
        license: 'IODL-2.0',
        attribution: 'Regione Lombardia',
        trustLevel: 'OFFICIAL',
      },
    });
    expect(job.json().artifact.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(job.json().artifact.downloadUrl).toContain('https://download.example.test/');
    const stored = [...files.values()][0]!;
    expect(JSON.parse(stored.toString())).toMatchObject({ type: 'FeatureCollection' });
  });

  it('accepts extract agent context without applying gateway policy', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId,
        typeName: 'boundaries',
        bbox: [9, 45, 10, 46],
        format: 'geojson',
        agent_mode: 'plan',
        agentRunId: 'run_extract_plan',
        agentClientSessionId: 'desktop_extract_1',
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().status).toBeTruthy();
  });
});
