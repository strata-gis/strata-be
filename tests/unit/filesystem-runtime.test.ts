import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { createConfig } from '../../src/core/config.js';
import { createFilesystemTaskQueue } from '../../src/core/filesystem-task-queue.js';
import { createFilesystemProjectObjectStore, registerFilesystemObjectRoutes } from '../../src/modules/projects/projects.filesystem-storage.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'strata-runtime-')); roots.push(root);
  return createConfig({ DATABASE_URL: 'postgresql://synthetic:synthetic@localhost/test',
    DIRECT_URL: 'postgresql://synthetic:synthetic@localhost/test', JWT_SECRET: 'synthetic-test-secret',
    TASK_QUEUE_DRIVER: 'filesystem', TASK_QUEUE_PATH: join(root, 'tasks'),
    DATAHUB_STORAGE_DRIVER: 'filesystem', DATAHUB_LOCAL_STORAGE_PATH: join(root, 'objects'),
    DATAHUB_PUBLIC_BASE_URL: 'https://example.test' });
}
describe('persistent single-host runtime', () => {
  it('allows the durable runner in production but rejects the in-memory development runner', () => {
    const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://synthetic:synthetic@localhost/test',
      DIRECT_URL: 'postgresql://synthetic:synthetic@localhost/test', JWT_SECRET: 'synthetic-test-secret',
      LOCAL_TASK_DRAIN_MS: '1000', INDEX_VECTOR_STORE: 'chroma' };
    expect(createConfig({ ...env, TASK_QUEUE_DRIVER: 'filesystem' }).LOCAL_TASK_DRAIN_MS).toBe(1000);
    expect(() => createConfig({ ...env, TASK_QUEUE_DRIVER: 'local-test' })).toThrow('development setting');
  });
  it('recovers tasks after restart, deduplicates concurrent submissions, retries failures and honors scheduleAt', async () => {
    const config = await setup(); const app = Fastify(); let calls = 0;
    app.post('/internal/tasks/provider-health', async (_req, reply) => { calls++; return reply.code(calls === 1 ? 503 : 200).send({}); });
    const queue = createFilesystemTaskQueue(config);
    await Promise.all(Array.from({ length: 8 }, () => queue.enqueue({ kind: 'provider-health', payload: {}, taskId: 'same' })));
    const restarted = createFilesystemTaskQueue(config); await restarted.drain(app); expect(calls).toBe(1);
    const files = (await readdir(config.TASK_QUEUE_PATH)).filter(x => x.endsWith('.json')); expect(files).toHaveLength(1);
    const path = join(config.TASK_QUEUE_PATH, files[0]!); const stored = JSON.parse(await readFile(path, 'utf8'));
    expect(stored.attempts).toBe(1); stored.due = 0; await writeFile(path, JSON.stringify(stored));
    await createFilesystemTaskQueue(config).drain(app); expect(calls).toBe(2);
    await restarted.drain(app); expect(calls).toBe(2);
    await restarted.enqueue({ kind: 'provider-health', payload: {}, scheduleAt: new Date(Date.now() + 60_000) });
    await restarted.drain(app); expect(calls).toBe(2); await app.close();
  });
  it('persists signed uploads, rejects tampering and overwrites, and verifies digests after restart', async () => {
    const config = await setup(); const app = Fastify(); await registerFilesystemObjectRoutes(app, config);
    const store = createFilesystemProjectObjectStore(config);
    const upload = await store.signUpload({ key: 'projects/synthetic/version.qgz', contentType: 'application/octet-stream', maxBytes: 8 });
    const url = new URL(upload.url); const path = url.pathname + url.search;
    expect((await app.inject({ method: 'PUT', url: path, headers: upload.headers, payload: Buffer.from('test') })).statusCode).toBe(201);
    expect((await app.inject({ method: 'PUT', url: path, headers: upload.headers, payload: Buffer.from('next') })).statusCode).toBe(409);
    const restarted = createFilesystemProjectObjectStore(config);
    expect(await restarted.inspectObject('projects/synthetic/version.qgz', 8)).toMatchObject({ exists: true, sizeBytes: 4 });
    const download = new URL((await restarted.signDownload({ key: 'projects/synthetic/version.qgz' })).url);
    expect((await app.inject(download.pathname + download.search)).body).toBe('test');
    download.searchParams.set('signature', 'a'.repeat(64));
    expect((await app.inject(download.pathname + download.search)).statusCode).toBe(403);
    await expect(store.signDownload({ key: '../escape' })).rejects.toThrow();
    const large = new URL((await store.signUpload({ key: 'large', contentType: 'application/octet-stream', maxBytes: 2 })).url);
    expect((await app.inject({ method: 'PUT', url: large.pathname + large.search, headers: upload.headers, payload: Buffer.from('oversize') })).statusCode).toBe(413);
    expect((await store.inspectObject('large', 8)).exists).toBe(false);
    await app.close();
  });
});
