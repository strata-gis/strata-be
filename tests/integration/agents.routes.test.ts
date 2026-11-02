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
let lastProviderTools: unknown[] | undefined;

const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    lastProviderTools = input.tools;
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
  it('scopes presets to Plan.allowedTools and expands aliases without unlocking other tools', async () => {
    const original = await prisma.plan.findUniqueOrThrow({ where: { tier: 'FREE' } });
    await prisma.plan.update({ where: { tier: 'FREE' }, data: { allowedTools: ['search'] } });

    try {
      const agents = await app.inject({ method: 'GET', url: '/v1/agents', headers: auth() });
      expect(agents.statusCode).toBe(200);
      expect(agents.json().toolCatalogVersion).toBe(12);
      const reviewer = agents.json().items.find((item: { mode: string }) => item.mode === 'reviewer');
      expect(reviewer).toMatchObject({ label: 'Reviewer' });
      expect(reviewer.allowedTools).toContain('search_workspace');
      expect(reviewer.allowedTools).toContain('web_search');
      expect(reviewer.allowedTools).toContain('catalog_search');
      expect(reviewer.allowedTools).not.toContain('echo');
      const editor = agents.json().items.find((item: { mode: string }) => item.mode === 'editor');
      expect(editor.allowedTools).not.toContain('run_python');
      expect(editor.allowedTools).not.toContain('download_file');

      const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
      expect(policy.statusCode).toBe(200);
      expect(policy.json().toolCatalogVersion).toBe(12);
      expect(Array.isArray(policy.json().mcpTools)).toBe(true);
      expect(policy.json().modes).toContain('ask_before_edits');
      expect(policy.json().allowedTools).toContain('web_search');
      expect(policy.json().allowedTools).not.toContain('run_python');
      expect(policy.json().allowedTools).not.toContain('propose_create_file');
      expect(policy.json().presets.map((preset: { mode: string }) => preset.mode)).toContain('planner');
      const planner = policy.json().presets.find((preset: { mode: string }) => preset.mode === 'planner');
      expect(planner.allowedTools).toEqual([]);
    } finally {
      await prisma.plan.update({ where: { tier: 'FREE' }, data: { allowedTools: original.allowedTools } });
    }
  });

  it('rejects mutating tools without agent_mode and drops tools outside the tier with metadata-only audit', async () => {
    const omitted = await app.inject({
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
    expect(omitted.statusCode).toBe(403);
    expect(omitted.json().error).toBe('agent_mode_forbids_edits');

    const original = await prisma.plan.findUniqueOrThrow({ where: { tier: 'FREE' } });
    await prisma.plan.update({
      where: { tier: 'FREE' },
      data: {
        allowedTools: Array.from(
          new Set([...original.allowedTools, 'query_sql', 'execute_sql', 'export_layer_to_postgis']),
        ),
      },
    });
    try {
      const executeSqlDenied = await app.inject({
        method: 'POST',
        url: '/ai/messages',
        headers: auth(),
        payload: {
          model: 'managed-plan',
          stream: false,
          messages: [{ role: 'user', content: 'Run SQL' }],
          tools: [{ name: 'execute_sql' }],
        },
      });
      expect(executeSqlDenied.statusCode).toBe(403);
      expect(executeSqlDenied.json().error).toBe('agent_mode_forbids_edits');

      const querySqlAllowed = await app.inject({
        method: 'POST',
        url: '/ai/messages',
        headers: auth(),
        payload: {
          model: 'managed-plan',
          stream: false,
          messages: [{ role: 'user', content: 'Select rows' }],
          tools: [{ name: 'query_sql' }],
        },
      });
      expect(querySqlAllowed.statusCode).toBe(200);
    } finally {
      await prisma.plan.update({ where: { tier: 'FREE' }, data: { allowedTools: original.allowedTools } });
    }

    const allowed = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        agent_mode: 'auto_edit',
        messages: [{ role: 'user', content: 'Use Python' }],
        tools: [{ name: 'run_python' }],
      },
    });
    expect(allowed.statusCode).toBe(200);

    // Desktop 1.6.3 sends its whole catalog: tools outside the tier are dropped, the turn still runs.
    const denied = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        agent_mode: 'auto_edit',
        messages: [{ role: 'user', content: 'Plan this' }],
        tools: [{ name: 'web_search' }, { name: 'read_chat_history' }, { name: 'datahub_extract' }, { name: 'trees_detect' }, { name: 'unknown_future_tool' }],
      },
    });
    expect(denied.statusCode).toBe(200);
    expect(lastProviderTools).toEqual([{ name: 'web_search' }, { name: 'read_chat_history' }]);
    const audit = await prisma.auditEvent.findFirst({
      where: { userId, type: 'policy_denied', toolName: 'datahub_extract' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toMatchObject({ outcome: 'denied' });
    expect(audit?.metadata).toMatchObject({ deniedTools: ['datahub_extract', 'trees_detect', 'unknown_future_tool'] });
    expect(JSON.stringify(audit?.metadata)).not.toContain('Plan this');
  });

  it('enforces managed run modes and approval before mutating tools', async () => {
    const clientSessionId = 'desktop-test-session';
    const ask = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask', model: 'managed-plan', tools: ['run_python'] },
    });
    expect(ask.statusCode).toBe(200);
    expect(ask.json().mode).toBe('ask');
    expect(ask.json().status).toBe('approved');
    expect(ask.json().requestedTools).not.toContain('run_python');

    const plan = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'plan', model: 'managed-plan', tools: ['search_workspace'] },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json()).toMatchObject({ mode: 'plan', status: 'approved', requestedTools: [] });

    const pending = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['echo'], clientSessionId },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({ mode: 'ask_before_edits', status: 'approval_required' });
    expect(pending.json().requestedTools).toContain('run_python');
    expect(pending.json().requestedTools).not.toEqual(['echo']);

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
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'], clientSessionId },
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
        agent_mode: 'ask_before_edits',
        agentClientSessionId: clientSessionId,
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
      payload: { clientSessionId },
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
        agent_mode: 'ask_before_edits',
        agentClientSessionId: clientSessionId,
        tools: [{ name: 'run_python' }],
        messages: [{ role: 'user', content: 'edit project' }],
      },
    });
    expect(allowed.statusCode).toBe(200);

    const heartbeat = await app.inject({
      method: 'POST',
      url: '/v1/agents/sessions/heartbeat',
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(heartbeat.statusCode).toBe(200);
    expect(heartbeat.json().expiresAt).toBeTypeOf('string');

    const closed = await app.inject({
      method: 'POST',
      url: '/v1/agents/sessions/close',
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(closed.statusCode).toBe(204);

    const revoked = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan', stream: false, agent_mode: 'ask_before_edits',
        agentRunId: gatedRun.json().id, agentClientSessionId: clientSessionId,
        tools: [{ name: 'run_python' }], messages: [{ role: 'user', content: 'edit again' }],
      },
    });
    expect(revoked.statusCode).toBe(403);

    const legacy = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan', stream: false, agent_mode: 'ask_before_edits',
        tools: [{ name: 'run_python' }], messages: [{ role: 'user', content: 'legacy client' }],
      },
    });
    expect(legacy.statusCode).toBe(403);
    expect(legacy.json().error).toBe('agent_client_upgrade_required');
  });

  it('rejects approving a completed run', async () => {
    const clientSessionId = 'desktop-complete-session';
    const gatedRun = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'], clientSessionId },
    });
    expect(gatedRun.statusCode).toBe(200);
    const approved = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${gatedRun.json().id}/approve`,
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(approved.statusCode).toBe(200);
    const completed = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${gatedRun.json().id}/complete`,
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().status).toBe('completed');
    const again = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${gatedRun.json().id}/approve`,
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('agent_run_invalid_transition');
  });

  it('exhausts agent tool rounds on gateway turns with tools', async () => {
    const clientSessionId = 'desktop-rounds-session';
    const gatedRun = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: { mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'], clientSessionId },
    });
    expect(gatedRun.statusCode).toBe(200);
    const runId = gatedRun.json().id as string;
    await prisma.agentRun.update({ where: { id: runId }, data: { maxToolRounds: 2 } });
    const approved = await app.inject({
      method: 'POST',
      url: `/v1/agents/runs/${runId}/approve`,
      headers: auth(),
      payload: { clientSessionId },
    });
    expect(approved.statusCode).toBe(200);

    const payload = {
      model: 'managed-plan',
      stream: false,
      agentRunId: runId,
      agent_mode: 'ask_before_edits',
      agentClientSessionId: clientSessionId,
      tools: [{ name: 'run_python' }],
      messages: [{ role: 'user', content: 'edit project' }],
    };
    expect((await app.inject({ method: 'POST', url: '/ai/messages', headers: auth(), payload })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/ai/messages', headers: auth(), payload })).statusCode).toBe(200);
    const exhausted = await app.inject({ method: 'POST', url: '/ai/messages', headers: auth(), payload });
    expect(exhausted.statusCode).toBe(403);
    expect(exhausted.json().error).toBe('agent_tool_rounds_exhausted');
    const row = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.roundCount).toBe(2);
    expect(row.maxToolRounds).toBe(2);
  });

  it('rejects agent runs for inaccessible workspaces', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/agents/runs',
      headers: auth(),
      payload: {
        mode: 'ask_before_edits', model: 'managed-plan', tools: ['run_python'],
        clientSessionId: 'workspace-session', workspaceId: 'workspace_not_accessible',
      },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe('workspace_not_found');
  });
});
