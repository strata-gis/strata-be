import { Readable } from 'node:stream';
import { afterAll, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import type { ArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';

export let app: FastifyInstance;
export let prisma: Database;
export let token: string;
export let freeToken: string;
export let taskQueue: ReturnType<typeof createLocalTaskQueue>;
export const files = new Map<string, Buffer>();
const originalPlans = new Map<string, string[]>();

export const brief = {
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
  // This fixture owns the synthetic registry created after its initial truncate.
  await prisma?.dataSource.deleteMany();
  await prisma?.$disconnect();
});
