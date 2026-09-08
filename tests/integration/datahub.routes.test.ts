import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import type { ArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';
import { inspectLayerZip } from '../../src/modules/discovery/qgis-kit.js';

let app: FastifyInstance;
let prisma: Database;
let token: string;
let endpointId: string;
let zipEndpointId: string;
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
  const zipSource = await prisma.dataSource.create({
    data: {
      slug: 'test-ade-lombardia-zip',
      name: 'Agenzia delle Entrate Catasto Lombardia test',
      kind: 'cadastre',
      territory: 'Lombardia',
      license: 'CC-BY-4.0',
      attribution: 'Agenzia delle Entrate',
      trustLevel: 'OFFICIAL',
      endpoints: { create: { protocol: 'HTTP', url: 'local-test://ade-lombardia-zip', version: '1.0' } },
    },
    include: { endpoints: true },
  });
  zipEndpointId = zipSource.endpoints[0]!.id;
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
      payload: { query: 'Geoportale Lombardia test', limit: 1 },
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
      payload: { query: 'Geoportale Lombardia test', limit: 1 },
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
      payload: { query: 'Geoportale Lombardia test', agent_mode: 'plan' },
    });
    expect(planned.statusCode).toBe(403);
    expect(planned.json().error).toBe('agent_mode_forbids_tools');
  });

  it('queues and processes a deterministic WFS GeoJSON extraction', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId,
        typeName: 'boundaries',
        bbox: [9, 45, 10, 46],
        format: 'geojson',
        agent_mode: 'auto_edit',
      },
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

  it('queues and processes a deterministic HTTP zip extraction', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId: zipEndpointId,
        typeName: 'LOMBARDIA.zip',
        bbox: [10.4, 44.9, 10.5, 45.0],
        format: 'zip',
        agent_mode: 'auto_edit',
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toMatchObject({ format: 'zip' });

    const task = await app.inject({
      method: 'POST',
      url: '/internal/tasks/datahub-extract',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: queued.json().id, typeName: 'LOMBARDIA.zip' },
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
      artifact: { format: 'ZIP', version: 1 },
      provenance: {
        endpointId: zipEndpointId,
        license: 'CC-BY-4.0',
        attribution: 'Agenzia delle Entrate',
        trustLevel: 'OFFICIAL',
      },
    });
    expect(job.json().artifact.sha256).toMatch(/^[0-9a-f]{64}$/u);
    const stored = [...files.values()].find((content) => content[0] === 0x50 && content[1] === 0x4b);
    expect(stored).toBeDefined();
    expect(inspectLayerZip('cadastre.zip', stored!)).toMatchObject({
      kind: 'shapefile_zip',
      qgisOpenable: true,
      issues: [],
    });
  });

  it('denies extract in plan mode even with desktop agent context', async () => {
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
        agentClientSessionId: 'desktop_extract_1',
      },
    });
    expect(queued.statusCode).toBe(403);
    expect(queued.json().error).toBe('agent_mode_forbids_tools');
  });

  it('denies extract without agent_mode as mutating-in-ask', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: { endpointId, typeName: 'boundaries', bbox: [9, 45, 10, 46], format: 'geojson' },
    });
    expect(queued.statusCode).toBe(403);
    expect(queued.json().error).toBe('agent_mode_forbids_edits');
  });

  it('queues extract with auto_edit and desktop agent context', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId,
        typeName: 'boundaries',
        bbox: [9, 45, 10, 46],
        format: 'geojson',
        agent_mode: 'auto_edit',
        agentClientSessionId: 'desktop_extract_auto',
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().status).toBeTruthy();
  });

  it('requires an approved ask_before_edits run before extract', async () => {
    const clientSessionId = 'desktop_extract_approval';
    const pending = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        mode: 'ask_before_edits',
        model: 'managed-plan',
        tools: ['datahub_extract'],
        clientSessionId,
      },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({ mode: 'ask_before_edits', status: 'approval_required' });

    const denied = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId,
        typeName: 'boundaries',
        bbox: [9, 45, 10, 46],
        format: 'geojson',
        agent_mode: 'ask_before_edits',
        agentRunId: pending.json().id,
        agentClientSessionId: clientSessionId,
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('agent_approval_required');

    const approved = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${pending.json().id}/approve`,
      headers: { authorization: `Bearer ${token}` },
      payload: { clientSessionId },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('approved');

    const queued = await app.inject({
      method: 'POST',
      url: '/v1/datahub/extract',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        endpointId,
        typeName: 'boundaries',
        bbox: [9, 45, 10, 46],
        format: 'geojson',
        agent_mode: 'ask_before_edits',
        agentRunId: pending.json().id,
        agentClientSessionId: clientSessionId,
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().status).toBeTruthy();
    const row = await prisma.agentRun.findUniqueOrThrow({ where: { id: pending.json().id } });
    expect(row.roundCount).toBe(0);
  });
});
