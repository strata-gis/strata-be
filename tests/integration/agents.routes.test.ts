import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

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
  const credits = createCreditsService({ repo: createCreditsRepository(prisma), prisma });
  await credits.grant({ accountId, amount: 100, reason: 'agents-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('managed agent policies', () => {
  it('returns seeded presets filtered by the authenticated tier', async () => {
    const agents = await app.inject({ method: 'GET', url: '/v1/agents', headers: auth() });
    expect(agents.statusCode).toBe(200);
    const reviewer = agents.json().items.find((item: { mode: string }) => item.mode === 'reviewer');
    expect(reviewer).toMatchObject({ label: 'Reviewer' });
    expect(reviewer.allowedTools).toEqual(['search']);

    const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
    expect(policy.statusCode).toBe(200);
    expect(policy.json().presets.map((preset: { mode: string }) => preset.mode)).toContain('planner');
    const planner = policy.json().presets.find((preset: { mode: string }) => preset.mode === 'planner');
    expect(planner.allowedTools).not.toContain('code');
  });

  it('enforces tool allowlists in the gateway and writes metadata-only audit', async () => {
    const denied = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        messages: [{ role: 'user', content: 'Plan this' }],
        tools: [{ name: 'code' }],
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('tool_not_allowed');

    const audit = await prisma.auditEvent.findFirst({
      where: { userId, type: 'policy_denied' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toMatchObject({ toolName: 'code', outcome: 'denied' });
    expect(JSON.stringify(audit?.metadata)).not.toContain('Plan this');
  });
});
