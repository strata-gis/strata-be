import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

let app: FastifyInstance;
let prisma: Database;
let token = '';
let userId = '';
let accountId = '';

const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    return {
      text: 'ok',
      provider: 'fake-provider',
      model: input.model,
      usage: { input_tokens: 3, output_tokens: 3 },
    };
  },
};

const auth = () => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, gatewayProviderAdapter: fakeProvider });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, audit_events, rate_limit_buckets CASCADE');

  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'agents@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUnique({ where: { email: 'agents@example.com' }, include: { account: true } });
  userId = user!.id;
  accountId = user!.account!.id;
  const credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await credits.grant({ accountId, amount: 100, reason: 'agents-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('managed agent policies', () => {
  it('returns presets filtered by tier while tolerating stale plan tool catalogs', async () => {
    await prisma.plan.update({ where: { tier: 'FREE' }, data: { allowedTools: ['search'] } });

    const agents = await app.inject({ method: 'GET', url: '/v1/agents', headers: auth() });
    expect(agents.statusCode).toBe(200);
    expect(agents.json().toolCatalogVersion).toBe(5);
    const reviewer = agents.json().items.find((item: { mode: string }) => item.mode === 'reviewer');
    expect(reviewer).toMatchObject({ label: 'Reviewer' });
    expect(reviewer.allowedTools).toContain('echo');
    expect(reviewer.allowedTools).toContain('search_workspace');
    expect(reviewer.allowedTools).toContain('web_search');
    expect(reviewer.allowedTools).toContain('catalog_search');
    const editor = agents.json().items.find((item: { mode: string }) => item.mode === 'editor');
    expect(editor.allowedTools).toContain('run_python');
    expect(editor.allowedTools).toContain('download_file');
    expect(editor.allowedTools).toContain('install_python_package');
    expect(editor.allowedTools).toContain('reorder_layers');

    const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
    expect(policy.statusCode).toBe(200);
    expect(policy.json().toolCatalogVersion).toBe(5);
    expect(policy.json().modes).toContain('ask_before_edits');
    expect(policy.json().allowedTools).toContain('run_python');
    expect(policy.json().allowedTools).toContain('propose_create_file');
    expect(policy.json().presets.map((preset: { mode: string }) => preset.mode)).toContain('planner');
    const planner = policy.json().presets.find((preset: { mode: string }) => preset.mode === 'planner');
    expect(planner.allowedTools).toEqual([]);
    const policyEditor = policy.json().presets.find((preset: { mode: string }) => preset.mode === 'editor');
    expect(policyEditor.allowedTools).toContain('run_python');
    expect(policyEditor.allowedTools).toContain('download_file');
    expect(policyEditor.allowedTools).toContain('install_python_package');
    expect(policyEditor.allowedTools).toContain('reorder_layers');
  });

  it('allows FREE mutating desktop tools but still rejects unknown tools with metadata-only audit', async () => {
    const allowed = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        messages: [{ role: 'user', content: 'Use Python' }],
        tools: [{ name: 'run_python' }],
      },
    });
    expect(allowed.statusCode).toBe(200);

    const denied = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        messages: [{ role: 'user', content: 'Plan this' }],
        tools: [{ name: 'unknown_future_tool' }],
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('tool_not_allowed');

    const audit = await prisma.auditEvent.findFirst({
      where: { userId, type: 'policy_denied' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toMatchObject({ toolName: 'unknown_future_tool', outcome: 'denied' });
    expect(JSON.stringify(audit?.metadata)).not.toContain('Plan this');
  });

  it('enforces managed run modes and approval before mutating tools', async () => {
    const ask = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask', model: 'managed-plan', tools: ['run_python'] },
    });
    expect(ask.statusCode).toBe(200);
    expect(ask.json()).toMatchObject({ mode: 'ask', status: 'blocked' });

    const plan = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'plan', model: 'managed-plan', tools: ['search_workspace'] },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json()).toMatchObject({ mode: 'plan', status: 'blocked' });

    const pending = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'] },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({ mode: 'ask_before_edits', status: 'approval_required' });

    await prisma.rateLimitBucket.deleteMany();
    const autoRun = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'auto_edit', model: 'managed-plan', tools: ['run_python'] },
    });
    expect(autoRun.statusCode).toBe(200);
    expect(autoRun.json()).toMatchObject({ mode: 'auto_edit', status: 'approved' });

    const gatedRun = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'] },
    });
    expect(gatedRun.statusCode).toBe(200);
    expect(gatedRun.json()).toMatchObject({ mode: 'ask_before_edits', status: 'approval_required' });

    const denied = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        agentRunId: gatedRun.json().id,
        tools: [{ name: 'run_python' }],
        messages: [{ role: 'user', content: 'edit project' }],
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('agent_approval_required');

    const approved = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${gatedRun.json().id}/approve`,
      headers: auth(),
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('approved');

    const allowed = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        agentRunId: gatedRun.json().id,
        tools: [{ name: 'run_python' }],
        messages: [{ role: 'user', content: 'edit project' }],
      },
    });
    expect(allowed.statusCode).toBe(200);
  });
});
