import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;

async function register(email: string): Promise<{ token: string; userId: string }> {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email } });
  return { token: res.json().accessToken as string, userId: user!.id };
}

async function setTier(userId: string, tier: 'FREE' | 'PRO' | 'ULTRA' | 'ENTERPRISE'): Promise<void> {
  await prisma.account.upsert({ where: { userId }, create: { userId, tier }, update: { tier } });
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma }); // STORAGE_PROVIDER defaults to the in-process local-test bucket
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('cloud project storage', () => {
  it('runs the full LIGHT save handshake and keeps projects owner-isolated', async () => {
    const owner = await register('project-owner@example.com');
    await setTier(owner.userId, 'PRO');
    const stranger = await register('project-stranger@example.com');

    const created = await app.inject({
      method: 'POST', url: '/v1/projects', headers: auth(owner.token), payload: { name: 'Piano regolatore' },
    });
    expect(created.statusCode).toBe(200);
    const projectId = created.json().id as string;
    expect(created.json()).toMatchObject({ name: 'Piano regolatore', currentVersion: null });

    // Begin a save → presigned PUT.
    const begin = await app.inject({
      method: 'POST', url: `/v1/projects/${projectId}/versions`, headers: auth(owner.token),
      payload: { sizeBytes: 4096, contentHash: 'sha256:deadbeefcafe', bundledLayers: [{ name: 'comuni', crs: 'EPSG:32632', fieldCount: 12 }] },
    });
    expect(begin.statusCode).toBe(200);
    const versionId = begin.json().version.id as string;
    expect(begin.json().version).toMatchObject({ version: 1, uploadState: 'PENDING', mode: 'LIGHT' });
    expect(begin.json().upload).toMatchObject({ method: 'PUT' });
    expect(typeof begin.json().upload.url).toBe('string');

    // Commit (the local-test bucket has recorded the declared bytes as if the PUT happened).
    const complete = await app.inject({
      method: 'POST', url: `/v1/projects/${projectId}/versions/${versionId}/complete`, headers: auth(owner.token),
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json().version).toMatchObject({ uploadState: 'COMMITTED', sizeBytes: 4096 });
    expect(complete.json().project.currentVersion.id).toBe(versionId);

    // Account total reflects the committed bytes.
    const account = await prisma.account.findUnique({ where: { userId: owner.userId } });
    expect(Number(account!.storageUsedBytes)).toBe(4096);

    // Download the current version → presigned GET.
    const download = await app.inject({ method: 'GET', url: `/v1/projects/${projectId}/download`, headers: auth(owner.token) });
    expect(download.statusCode).toBe(200);
    expect(download.json()).toMatchObject({ version: 1 });
    expect(typeof download.json().url).toBe('string');

    // Version history lists the one committed snapshot.
    const versions = await app.inject({ method: 'GET', url: `/v1/projects/${projectId}/versions`, headers: auth(owner.token) });
    expect(versions.json().items).toHaveLength(1);

    // A stranger cannot see the project.
    const strangerGet = await app.inject({ method: 'GET', url: `/v1/projects/${projectId}`, headers: auth(stranger.token) });
    expect(strangerGet.statusCode).toBe(404);
  });

  it('rejects geometry-bearing layer cards with 400', async () => {
    const owner = await register('project-geometry@example.com');
    await setTier(owner.userId, 'PRO');
    const created = await app.inject({ method: 'POST', url: '/v1/projects', headers: auth(owner.token), payload: { name: 'Leak' } });
    const projectId = created.json().id as string;
    const begin = await app.inject({
      method: 'POST', url: `/v1/projects/${projectId}/versions`, headers: auth(owner.token),
      payload: { sizeBytes: 10, contentHash: 'sha256:00112233', bundledLayers: [{ name: 'roads', geometry: 'LINESTRING(1 2, 3 4)' }] },
    });
    expect(begin.statusCode).toBe(400);
  });

  it('forbids cloud save on the FREE tier (no quota)', async () => {
    const free = await register('project-free@example.com');
    await setTier(free.userId, 'FREE');
    const created = await app.inject({ method: 'POST', url: '/v1/projects', headers: auth(free.token), payload: { name: 'Free project' } });
    const projectId = created.json().id as string;
    const begin = await app.inject({
      method: 'POST', url: `/v1/projects/${projectId}/versions`, headers: auth(free.token),
      payload: { sizeBytes: 10, contentHash: 'sha256:44556677' },
    });
    expect(begin.statusCode).toBe(403);
  });
});
