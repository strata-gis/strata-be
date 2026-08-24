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
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        bbox: [10.4, 44.9, 10.5, 45.0],
        region: 'lombardia',
        format: 'geojson',
        agent_mode: 'auto_edit',
      },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toMatchObject({ format: 'geojson' });

    const task = await app.inject({
      method: 'POST',
      url: '/internal/tasks/trees-detect',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: { jobId: queued.json().id, region: 'lombardia' },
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

  it('denies detect in plan mode', async () => {
    const queued = await app.inject({
      method: 'POST',
      url: '/v1/trees/detect',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        bbox: [10.4, 44.9, 10.5, 45.0],
        region: 'lombardia',
        format: 'geojson',
        agent_mode: 'plan',
      },
    });
    expect(queued.statusCode).toBe(403);
    expect(queued.json().error).toBe('agent_mode_forbids_tools');
  });
});
