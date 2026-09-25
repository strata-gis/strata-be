import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import type { ArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';
import { createLocalTestTreesRunner } from '../../src/modules/trees/trees.pipeline.js';

let app: FastifyInstance;
let prisma: Database;
let token: string;
const files = new Map<string, Buffer>();
const originalPlans = new Map<string, string[]>();
const milan = [9.15, 45.44, 9.22, 45.50];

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
      tier: 'PRO', name: 'Pro', allowedModels: [], allowedTools: ['trees_detect'],
    },
    update: { allowedTools: ['trees_detect'] },
  });
  await prisma.plan.upsert({
    where: { tier: 'FREE' },
    create: { tier: 'FREE', name: 'Free', allowedModels: [], allowedTools: [] },
    update: { allowedTools: [] },
  });
  await prisma.toolPrice.upsert({
    where: { toolName: 'trees_detect' },
    create: { toolName: 'trees_detect', credits: 1 },
    update: { credits: 1 },
  });
  await prisma.dataSource.create({
    data: {
      slug: 'agenzia-entrate-catasto-lombardia',
      name: 'Agenzia delle Entrate Catasto Lombardia',
      kind: 'cadastre',
      territory: 'Lombardia',
      license: 'CC-BY-4.0',
      attribution: 'Agenzia delle Entrate',
      trustLevel: 'OFFICIAL',
      endpoints: { create: { protocol: 'HTTP', url: 'local-test://ade-lombardia-zip', version: '1.0' } },
    },
  });
  const taskQueue = createLocalTaskQueue(config);
  const storage: ArtifactStorage = {
    async put(path, content) { files.set(path, content); },
    async read(path) { return files.get(path)!; },
    async signedUrl(path, expiresAt) {
      return `https://download.example.test/${encodeURIComponent(path)}?expires=${expiresAt.getTime()}`;
    },
  };
  app = await createApp({
    config,
    prisma,
    taskQueue,
    artifactStorage: storage,
    treesPipelineRunner: createLocalTestTreesRunner(),
  });
  const register = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'trees@example.com', password: 'supersecret123' },
  });
  token = register.json().accessToken;
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'trees@example.com' }, include: { account: true } });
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

describe('Trees detect routes', () => {
  it('queues and processes a deterministic public-tree detection', async () => {
    files.clear();
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        bbox: milan,
        region: 'lombardia',
        format: 'geojson',
        agent_mode: 'auto_edit',
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toMatchObject({ format: 'geojson', region: 'lombardia' });

    const task = await app.inject({
      method: 'POST',
      url: '/internal/tasks/trees-detect',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: queued.json().id, region: 'lombardia', cadastreZipUrl: 'local-test://ade-lombardia-zip' },
    });
    expect(task.statusCode).toBe(200);

    const job = await app.inject({
      method: 'GET',
      url: `/v1/trees/jobs/${queued.json().id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(job.statusCode).toBe(200);
    expect(job.json()).toMatchObject({
      status: 'SUCCEEDED',
      artifact: { format: 'GEOJSON', version: 1 },
      provenance: { license: 'CC-BY-4.0', attribution: 'Agenzia delle Entrate' },
    });
    const stored = [...files.values()][0]!;
    const geojson = JSON.parse(stored.toString());
    expect(geojson.type).toBe('FeatureCollection');
    expect(geojson.features.map((feature: { id: string }) => feature.id)).toEqual([
      'street-significant',
      'park-significant',
    ]);
  });

  it('returns quality counts and confidenceKind on a completed job', async () => {
    files.clear();
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: { bbox: milan, format: 'geojson', agent_mode: 'auto_edit' },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().region).toBe('lombardia');
    await app.inject({
      method: 'POST',
      url: '/internal/tasks/trees-detect',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: queued.json().id, region: 'lombardia' },
    });
    const job = await app.inject({
      method: 'GET',
      url: `/v1/trees/jobs/${queued.json().id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(job.json().quality).toMatchObject({
      precisionClass: 'method_declared',
      confidenceKind: 'placeholder',
      counts: { kept: 2 },
    });
    const geojson = JSON.parse([...files.values()].at(-1)!.toString());
    expect(geojson.provenance.quality.counts.kept).toBe(2);
  });

  it('infers region when omitted and rejects a bbox outside Italy', async () => {
    const inferred = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: { bbox: milan, format: 'geojson', agent_mode: 'auto_edit' },
    });
    expect(inferred.statusCode).toBe(202);
    expect(inferred.json().region).toBe('lombardia');

    const outside = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: { bbox: [2.2, 48.8, 2.3, 48.9], format: 'geojson', agent_mode: 'auto_edit' },
    });
    expect(outside.statusCode).toBe(400);
    expect(outside.json().error).toBe('region_not_inferred');
  });

  it('records cadastre usage in the job quality report', async () => {
    files.clear();
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: { bbox: milan, format: 'geojson', agent_mode: 'auto_edit' },
    });
    await app.inject({
      method: 'POST',
      url: '/internal/tasks/trees-detect',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: {
        jobId: queued.json().id,
        region: 'lombardia',
        cadastreZipUrl: 'local-test://ade-lombardia-zip',
      },
    });
    const stored = JSON.parse([...files.values()].at(-1)!.toString());
    expect(stored.provenance.cadastreUrl).toBe('local-test://ade-lombardia-zip');
    expect(stored.provenance.quality.imagery.source).toBe('local-test://ade-lombardia-zip');
  });

  it('cancels a queued detection: it never runs and its credits come back', async () => {
    files.clear();
    const auth = { authorization: `Bearer ${token}` };
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: auth,
      payload: { bbox: milan, region: 'lombardia', format: 'geojson', agent_mode: 'auto_edit' },
    });
    expect(queued.statusCode).toBe(202);
    const id = queued.json().id as string;

    const cancelled = await app.inject({ method: 'POST', url: `/v1/trees/jobs/${id}/cancel`, headers: auth, payload: {} });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toEqual({ id, status: 'CANCELLED' });
    const hold = await prisma.dataJob.findUniqueOrThrow({ where: { id }, include: { creditHold: true } });
    expect(hold.creditHold?.status).toBe('RELEASED');

    // The queued task arrives afterwards and does nothing.
    await app.inject({
      method: 'POST',
      url: '/internal/tasks/trees-detect',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: id, region: 'lombardia', cadastreZipUrl: 'local-test://ade-lombardia-zip' },
    });
    const job = await app.inject({ method: 'GET', url: `/v1/trees/jobs/${id}`, headers: auth });
    expect(job.json()).toMatchObject({ status: 'CANCELLED', artifact: null });
    expect(files.size).toBe(0);

    // Cancelling again, or a job that already ended, only reports its state.
    const again = await app.inject({ method: 'POST', url: `/v1/trees/jobs/${id}/cancel`, headers: auth, payload: {} });
    expect(again.json()).toEqual({ id, status: 'CANCELLED' });
    const missing = await app.inject({ method: 'POST', url: '/v1/trees/jobs/not-a-job/cancel', headers: auth, payload: {} });
    expect(missing.statusCode).toBe(404);
  });

  it('denies detect in plan mode', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        bbox: milan,
        region: 'lombardia',
        format: 'geojson',
        agent_mode: 'plan',
      },
    });
    expect(queued.statusCode).toBe(403);
    expect(queued.json().error).toBe('agent_mode_forbids_tools');
  });
});
