import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';
import { createEchoDefinition } from './agent-jobs.fixture.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createAnthropicBudgetRepository } from '../../src/modules/gateway/gateway.anthropic-budget.repository.js';
import { managedProviderKey } from '../../src/modules/gateway/gateway.cooldown.service.js';
import { FAST_MODEL, MANAGED_PLAN_MODEL } from '../../src/modules/pricing/curated-models.js';

const OR_KEY = 'synthetic-strata-anthropic-failover';
const TEST_KEY = 'sk-ant-api03-synthetic-fixture';
const CLAUDE_HAIKU = 'claude-haiku-5-5';
const TOOL = { name: 'list_project_layers', description: 'List layers', input_schema: { type: 'object', properties: {} } };
const INPUT = { model: 'managed-plan', messages: [{ role: 'user', content: 'synthetic map' }], persist: false };
const LOCAL_API = 'https://openrouter.ai/api/v1';
const ANTHROPIC_API = 'https://api.anthropic.com/v1/messages';

let app: FastifyInstance;
let prisma: Database;
let token: string;
let accountId: string;
let workspaceId: string;
let taskQueue: LocalTaskQueue;
let storagePath: string;
let primaryMode: 'funding' | 'healthy' | 'partial' | 'connect' | 'sentTimeout';
let availableBalance: number;
let claudeStatus: number;
let calls: Array<{ url: string; body: Record<string, unknown> | null }>;

function sse(events: unknown[], line = '\r\n') {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}${line}${line}`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function request(payload = {}, stream = false) {
  return app.inject({
    method: 'POST', url: '/ai/messages', headers: { authorization: `Bearer ${token}` },
    payload: { ...INPUT, stream, ...payload },
  });
}

async function startApp() {
  const config = createConfig();
  taskQueue = createLocalTaskQueue(config);
  app = await createApp({
    prisma, taskQueue, agentDefinitions: [createEchoDefinition({ step1: 0, step2: 0 })], config: {
      ...config, DATAHUB_LOCAL_STORAGE_PATH: storagePath, AGENT_JOBS_ENABLED: true, OPENROUTER_API_KEY: OR_KEY, ANTHROPIC_API_KEY: TEST_KEY,
      MANAGED_ANTHROPIC_FALLBACK_ENABLED: true,
    },
  });
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) throw new Error('Dedicated test DB required');
  prisma = createPrisma(config.DATABASE_URL);
  storagePath = await mkdtemp(join(tmpdir(), 'strata-anthropic-fallback-'));
  await startApp();
  const email = `__test_fallback_${crypto.randomUUID()}@example.invalid`;
  const registered = await app.inject({
    method: 'POST', url: '/v1/auth/register', payload: { email, password: 'synthetic-password-123' },
  });
  expect(registered.statusCode).toBe(201);
  token = registered.json().accessToken;
  const account = await prisma.account.findFirstOrThrow({ where: { user: { email } } });
  accountId = account.id;
  workspaceId = (await prisma.workspace.create({ data: {
    ownerId: account.userId, fingerprint: 'synthetic-fallback-workspace', name: 'Fallback test',
  } })).id;
});

beforeEach(async () => {
  await app.close();
  await startApp();
  primaryMode = 'funding';
  availableBalance = 0;
  claudeStatus = 200;
  calls = [];
  await prisma.managedProviderCooldown.deleteMany({ where: { key: managedProviderKey(OR_KEY) } });
  await prisma.managedAnthropicSpend.deleteMany();
  await prisma.creditBalance.update({ where: { accountId }, data: { available: 50_000 } });

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ url, body });
    if (url === `${LOCAL_API}/credits`) return Response.json({ data: { total_credits: availableBalance, total_usage: 0 } });
    if (url === `${LOCAL_API}/key`) return Response.json({ data: { limit_remaining: null } });
    if (url === `${LOCAL_API}/chat/completions`) {
      if (primaryMode === 'connect') throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
      if (primaryMode === 'sentTimeout') throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
      if (primaryMode === 'funding') {
        return Response.json({ error: { metadata: { limit_source: 'openrouter_credits' } } }, { status: 402 });
      }
      if (primaryMode === 'partial') return sse([
        { model: body?.model, choices: [{ delta: { content: 'Partial' } }] },
        { error: { code: 503 }, choices: [] },
      ], '\n');
      return Response.json({
        model: body?.model, choices: [{ message: { content: 'primary' } }], usage: { prompt_tokens: 20, completion_tokens: 9 },
      });
    }
    if (url === `${ANTHROPIC_API}/count_tokens`) return Response.json({ input_tokens: 100 });
    if (url === ANTHROPIC_API) {
      if (claudeStatus !== 200) return Response.json({ error: { type: 'api_error' } }, { status: claudeStatus });
      if (body?.stream) return sse([
        { type: 'message_start', message: { model: body.model, usage: { input_tokens: 80 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_test', name: 'list_project_layers', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
        { type: 'message_stop' },
      ]);
      const text = body?.system === 'Reply with JSON {"summary": string}.' ? '{"summary":"fallback job"}' : 'fallback';
      return Response.json({ model: body?.model, content: [{ type: 'text', text }],
        stop_reason: 'end_turn', usage: { input_tokens: 80, output_tokens: 9 } }, { headers: { 'request-id': 'req_test' } });
    }
    throw new Error('Unexpected fetch during gateway integration test');
  });
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  if (storagePath) await rm(storagePath, { recursive: true, force: true });
});

describe('managed Anthropic fallback', () => {
  it('serves Free using Lite after a 402, settles one hold, and restores OpenRouter after health recovery', async () => {
    const before = await prisma.creditHold.count({ where: { accountId, status: 'SETTLED' } });
    const first = await request({ max_tokens: 8192 });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ content: 'fallback' });
    expect(calls.find(({ url }) => url === ANTHROPIC_API)?.body).toMatchObject({
      model: CLAUDE_HAIKU, max_tokens: 1024, output_config: { effort: 'low' },
    });
    expect(await prisma.creditHold.count({ where: { accountId, status: 'SETTLED' } })).toBe(before + 1);
    expect(await prisma.managedAnthropicSpend.findFirst()).toMatchObject({
      bookedMicros: 13, settledAt: expect.any(Date), providerRequestId: 'req_test',
    });

    expect((await request()).statusCode).toBe(200);
    expect(calls.filter(({ url }) => url.endsWith('/chat/completions'))).toHaveLength(1);
    primaryMode = 'healthy';
    availableBalance = 1;
    const health = await app.inject({ method: 'POST', url: '/internal/tasks/provider-health',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET }, payload: {} });
    expect(health.statusCode).toBe(200);
    const restored = await request();
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ content: 'primary' });
    expect(calls.filter(({ url }) => url === ANTHROPIC_API)).toHaveLength(2);
    expect(calls.at(-1)?.body).toMatchObject({ model: MANAGED_PLAN_MODEL });
  });

  it('retains a normalized image and streams a complete GIS tool call under the same model cap', async () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'dGVzdA==' } };
    const result = await request({
      tools: [TOOL], messages: [{ role: 'user', content: [{ type: 'text', text: 'List map layers' }, image] }],
    }, true);
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain('"name":"list_project_layers"');
    expect(result.body).toContain('"stop_reason":"tool_use"');
    expect(calls.find(({ url }) => url === ANTHROPIC_API)?.body).toMatchObject({
      tools: [TOOL], messages: [{ role: 'user', content: [expect.any(Object), image] }],
    });
  });

  it('does not replay an OpenRouter turn that has already emitted text or may have been accepted', async () => {
    primaryMode = 'partial';
    const partial = await request({}, true);
    expect(partial.body).toContain('Partial');
    expect(partial.body).toContain('"partial_output":true');
    primaryMode = 'sentTimeout';
    expect((await request()).statusCode).toBe(500);
    expect(calls.filter(({ url }) => url.startsWith(ANTHROPIC_API))).toHaveLength(0);
  });

  it('falls back on a connection failure before send and retains explicit Standard', async () => {
    primaryMode = 'connect';
    const result = await request({ model: MANAGED_PLAN_MODEL });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ content: 'fallback' });
    expect(calls.find(({ url }) => url === ANTHROPIC_API)?.body).toMatchObject({ model: 'claude-sonnet-5-5' });
  });

  it('requires a funded Strata account before initiating any external request', async () => {
    await prisma.creditBalance.update({ where: { accountId }, data: { available: 0 } });
    const result = await request();
    expect(result.statusCode).toBe(402);
    expect(result.json()).toMatchObject({ error: 'insufficient_credits' });
    expect(calls).toEqual([]);
  });

  it('retains an uncertain Anthropic charge and releases the Strata hold', async () => {
    claudeStatus = 503;
    const result = await request();
    expect(result.statusCode).toBe(503);
    const hold = await prisma.creditHold.findFirst({ where: { accountId }, orderBy: { createdAt: 'desc' } });
    expect(hold?.status).toBe('RELEASED');
    expect(await prisma.managedAnthropicSpend.findFirst()).toMatchObject({ settledAt: null, bookedMicros: expect.any(Number) });
  });

  it('finishes a server-side job through Claude without a per-call Strata hold', async () => {
    const created = await app.inject({
      method: 'POST', url: '/v1/agent-jobs',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'synthetic-fallback-job' },
      payload: { agentId: 'echo_graph', input: { word: 'Map' }, maxCredits: 5, context: { workspaceId } },
    });
    expect(created.statusCode).toBe(202);
    await taskQueue.drain(app);
    expect(await prisma.agentJob.findFirst({ where: { workspaceId } })).toMatchObject({ status: 'SUCCEEDED', spentCredits: 2 });
    expect(await prisma.managedAnthropicSpend.findFirst()).toMatchObject({ model: FAST_MODEL, settledAt: expect.any(Date) });
    expect(calls.find(({ url }) => url === ANTHROPIC_API)?.body).toMatchObject({
      model: CLAUDE_HAIKU, thinking: { type: 'disabled' },
    });
    expect(await prisma.creditHold.count({ where: { accountId, refType: 'chat_request', status: 'OPEN' } })).toBe(0);
  });

  it('serializes reservations across connections and applies the monthly ceiling', async () => {
    const ledger = createAnthropicBudgetRepository(prisma);
    const reserve = (bookedMicros: number, day = 2_000_000, month = 60_000_000) => ledger.reserve({
      requestId: crypto.randomUUID(), model: FAST_MODEL, reason: 'test', bookedMicros,
    }, day, month);
    const results = await Promise.all(Array.from({ length: 7 }, () => reserve(800_000)));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await reserve(300_000, 2_000_000, 1_700_000)).toBe(false);
    expect(await reserve(300_000)).toBe(true);
  });
});
