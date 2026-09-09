import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalProjectObjectStore } from '../../src/modules/projects/projects.storage.js';

let app: FastifyInstance;
let prisma: Database;
let storage: ReturnType<typeof createLocalProjectObjectStore>;
let taskSecret = '';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const digest = (content: Buffer) => `sha256:${createHash('sha256').update(content).digest('hex')}`;

async function register(email: string): Promise<{ token: string; userId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email, password: 'supersecret123' },
  });
  expect(response.statusCode).toBe(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: response.json().accessToken as string, userId: user.id };
}

async function setTier(userId: string, tier: 'FREE' | 'PRO'): Promise<void> {
  await prisma.account.update({ where: { userId }, data: { tier } });
}

async function createProject(token: string, name = 'City plan'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/projects',
    headers: auth(token),
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return response.json().id as string;
}

async function beginVersion(token: string, projectId: string, content: Buffer) {
  return app.inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/versions`,
    headers: auth(token),
    payload: { sizeBytes: content.length, contentHash: digest(content) },
  });
}

function objectKey(userId: string, projectId: string, version: number): string {
  return `projects/${userId}/${projectId}/v${version}.qgz`;
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  storage = createLocalProjectObjectStore(config);
  taskSecret = config.TASK_HANDLER_SECRET;
  app = await createApp({ config, prisma, projectObjectStore: storage });
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
  await prisma.plan.update({
    where: { tier: 'PRO' },
    data: { storageQuotaMiB: 5_120, maxVersionsRetained: 5 },
  });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('cloud project storage', () => {
  it('publishes the project handshake in OpenAPI', async () => {
    const response = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(response.statusCode).toBe(200);
    const paths = response.json().paths as Record<string, unknown>;
    expect(paths['/v1/projects']).toBeDefined();
    expect(paths['/v1/projects/{id}/versions']).toBeDefined();
    expect(paths['/v1/projects/{id}/versions/{versionId}/complete']).toBeDefined();
  });

  it('requires an explicit upload and completes the owner-isolated LIGHT handshake', async () => {
    const owner = await register('project-owner@example.com');
    await setTier(owner.userId, 'PRO');
    const stranger = await register('project-stranger@example.com');
    const projectId = await createProject(owner.token);
    const content = Buffer.from('synthetic qgz project');
    const begin = await beginVersion(owner.token, projectId, content);
    expect(begin.statusCode).toBe(200);
    const versionId = begin.json().version.id as string;

    const missing = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions/${versionId}/complete`,
      headers: auth(owner.token),
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('upload_not_found');

    await storage.putForTest(objectKey(owner.userId, projectId, 1), content);
    const completed = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions/${versionId}/complete`,
      headers: auth(owner.token),
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().project.currentVersion.id).toBe(versionId);
    const account = await prisma.account.findUniqueOrThrow({ where: { userId: owner.userId } });
    expect(account.storageUsedBytes).toBe(BigInt(content.length));

    const hidden = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: auth(stranger.token),
    });
    expect(hidden.statusCode).toBe(404);
  });

  it('serializes quota reservations and version numbers under concurrency', async () => {
    const owner = await register('project-concurrency@example.com');
    await setTier(owner.userId, 'PRO');
    await prisma.plan.update({
      where: { tier: 'PRO' },
      data: { storageQuotaMiB: 1 },
    });
    const projectId = await createProject(owner.token);
    const content = Buffer.alloc(700_000, 1);
    const quotaResults = await Promise.all([
      beginVersion(owner.token, projectId, content),
      beginVersion(owner.token, projectId, content),
    ]);
    expect(quotaResults.map(({ statusCode }) => statusCode).sort()).toEqual([200, 402]);

    await prisma.projectVersion.deleteMany({ where: { projectId } });
    await prisma.plan.update({ where: { tier: 'PRO' }, data: { storageQuotaMiB: 5_120 } });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => beginVersion(owner.token, projectId, Buffer.from(`project-${index}`))),
    );
    expect(results.every(({ statusCode }) => statusCode === 200)).toBe(true);
    expect(results.map((result) => result.json().version.version).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('commits once under concurrency and never rolls the current version backward', async () => {
    const owner = await register('project-commit@example.com');
    await setTier(owner.userId, 'PRO');
    const projectId = await createProject(owner.token);
    const firstContent = Buffer.from('first project');
    const secondContent = Buffer.from('second project');
    const first = await beginVersion(owner.token, projectId, firstContent);
    const second = await beginVersion(owner.token, projectId, secondContent);
    const firstId = first.json().version.id as string;
    const secondId = second.json().version.id as string;
    await storage.putForTest(objectKey(owner.userId, projectId, 1), firstContent);
    await storage.putForTest(objectKey(owner.userId, projectId, 2), secondContent);

    const completionUrl = `/v1/projects/${projectId}/versions/${secondId}/complete`;
    const duplicate = await Promise.all([
      app.inject({ method: 'POST', url: completionUrl, headers: auth(owner.token) }),
      app.inject({ method: 'POST', url: completionUrl, headers: auth(owner.token) }),
    ]);
    expect(duplicate.every(({ statusCode }) => statusCode === 200)).toBe(true);
    let account = await prisma.account.findUniqueOrThrow({ where: { userId: owner.userId } });
    expect(account.storageUsedBytes).toBe(BigInt(secondContent.length));

    const delayed = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions/${firstId}/complete`,
      headers: auth(owner.token),
    });
    expect(delayed.statusCode).toBe(200);
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(project.currentVersionId).toBe(secondId);
    account = await prisma.account.findUniqueOrThrow({ where: { userId: owner.userId } });
    expect(account.storageUsedBytes).toBe(BigInt(firstContent.length + secondContent.length));
  });

  it('rejects foreign workspaces, invalid hashes, metadata leaks and FREE saves', async () => {
    const owner = await register('project-auth@example.com');
    const stranger = await register('project-workspace-owner@example.com');
    await setTier(owner.userId, 'PRO');
    const workspace = await prisma.workspace.create({
      data: { ownerId: stranger.userId, fingerprint: 'foreign', name: 'Foreign' },
    });
    const foreign = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: auth(owner.token),
      payload: { name: 'Invalid', workspaceId: workspace.id },
    });
    expect(foreign.statusCode).toBe(404);

    const projectId = await createProject(owner.token);
    const invalidHash = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions`,
      headers: auth(owner.token),
      payload: { sizeBytes: 10, contentHash: 'sha256:short' },
    });
    expect(invalidHash.statusCode).toBe(400);
    const geometry = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions`,
      headers: auth(owner.token),
      payload: {
        sizeBytes: 10,
        contentHash: digest(Buffer.alloc(10)),
        bundledLayers: [{ name: 'roads', coordinates: [1, 2] }],
      },
    });
    expect(geometry.statusCode).toBe(400);

    await setTier(owner.userId, 'FREE');
    const free = await beginVersion(owner.token, projectId, Buffer.from('free'));
    expect(free.statusCode).toBe(403);
  });

  it('reconciles expired uploads and durable project deletion tombstones', async () => {
    const owner = await register('project-cleanup@example.com');
    await setTier(owner.userId, 'PRO');
    const projectId = await createProject(owner.token);
    const content = Buffer.from('cleanup project');
    const begin = await beginVersion(owner.token, projectId, content);
    const versionId = begin.json().version.id as string;
    await storage.putForTest(objectKey(owner.userId, projectId, 1), content);
    await prisma.projectVersion.update({
      where: { id: versionId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const reconcile = await app.inject({
      method: 'POST',
      url: '/internal/tasks/projects-reconcile',
      headers: { 'x-strata-task-secret': taskSecret },
      payload: {},
    });
    expect(reconcile.statusCode).toBe(200);
    expect(await prisma.projectVersion.findUnique({ where: { id: versionId } })).toBeNull();

    const committed = await beginVersion(owner.token, projectId, content);
    await storage.putForTest(objectKey(owner.userId, projectId, 1), content);
    await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/versions/${committed.json().version.id}/complete`,
      headers: auth(owner.token),
    });
    const removed = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}`,
      headers: auth(owner.token),
    });
    expect(removed.statusCode).toBe(200);
    expect(await prisma.project.findUnique({ where: { id: projectId } })).not.toBeNull();
    await app.inject({
      method: 'POST',
      url: '/internal/tasks/projects-reconcile',
      headers: { 'x-strata-task-secret': taskSecret },
      payload: {},
    });
    expect(await prisma.project.findUnique({ where: { id: projectId } })).toBeNull();
    const account = await prisma.account.findUniqueOrThrow({ where: { userId: owner.userId } });
    expect(account.storageUsedBytes).toBe(0n);
  });
});
