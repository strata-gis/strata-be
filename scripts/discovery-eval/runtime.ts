import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve, isAbsolute } from 'node:path';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma } from '../../src/core/prisma.js';
import { createLocalTaskQueue } from '../../src/core/tasks.js';
import { evaluationRepository } from './repository.js';

export type Json = Record<string, unknown>;
export const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export async function evaluationRuntime(output: string) {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert(['localhost', '127.0.0.1'].includes(db.hostname) && db.pathname.endsWith('_test'), 'A dedicated local *_test database is required');
  assert(db.port === '35433' && db.pathname === '/strata_discovery_efficacy_test', 'Use the isolated efficacy database on port 35433');
  assert(isAbsolute(output), 'An absolute output path on the development SSD is required');
  await mkdir(output, { recursive: true });
  const base = 'http://127.0.0.1:35435';
  const config = createConfig({ ...process.env, NODE_ENV: 'development', DISCOVERY_ENABLED: 'true',
    STRIPE_SECRET_KEY: undefined, OPENROUTER_API_KEY: undefined, TASK_QUEUE_DRIVER: 'local-test',
    DATAHUB_STORAGE_DRIVER: 'local-test', DATAHUB_PUBLIC_BASE_URL: base,
    DISCOVERY_SCRATCH_PATH: resolve(output, 'scratch'), DATAHUB_LOCAL_STORAGE_PATH: resolve(output, 'artifacts'),
    EMBEDDINGS_PROVIDER: 'local-test', INDEX_VECTOR_STORE: 'chroma' });
  assert(!config.isTest, 'Live evaluation must use real destination, protocol and GIS checks');
  const fallbackLive = config.WEB_SEARCH_PROVIDER !== 'local-test' && config.WEB_FETCH_PROVIDER !== 'local-test';
  if (process.env.DISCOVERY_EVAL_REQUIRE_WEB === 'true') assert(fallbackLive, 'Real web providers and credentials are required for this gate');
  const prisma = createPrisma(config.DATABASE_URL);
  const repo = evaluationRepository(prisma);
  const tasks = createLocalTaskQueue(config);
  const app = await createApp({ config, prisma, taskQueue: tasks });
  await app.listen({ host: '127.0.0.1', port: 35435 });
  let token = '';
  let refreshToken = '';
  let refreshing: Promise<void> | undefined;
  async function call(path: string, body?: Json, key?: string) {
    const send = () => fetch(new URL(path, base), { method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    let response = await send();
    if (response.status === 401 && refreshToken) {
      await response.body?.cancel();
      refreshing ??= (async () => {
        const rotated = await fetch(new URL('/v1/auth/refresh', base), { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken }), signal: AbortSignal.timeout(30_000) });
        assert.equal(rotated.status, 200, 'Evaluation session refresh failed');
        const tokens = object(await rotated.json());
        token = String(tokens.accessToken); refreshToken = String(tokens.refreshToken);
      })().finally(() => { refreshing = undefined; });
      await refreshing;
      response = await send();
    }
    return { status: response.status, body: object(await response.json()) };
  }
  const email = `__test_discovery_${randomUUID()}@example.invalid`;
  const registered = await call('/v1/auth/register', { email, password: randomUUID() });
  assert.equal(registered.status, 201);
  token = String(registered.body.accessToken);
  refreshToken = String(registered.body.refreshToken);
  const account = await repo.provision(email);
  return { app, tasks, repo, account, call, fallbackLive, base,
    async close() { await app.close(); await prisma.$disconnect(); } };
}
export type EvaluationRuntime = Awaited<ReturnType<typeof evaluationRuntime>>;
