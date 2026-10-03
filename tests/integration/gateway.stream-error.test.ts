import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { openRouterUpstreamError, type GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

let app: FastifyInstance;
let prisma: Database;
let token = '';
let secondApp: FastifyInstance;
let calls = 0;
let recovered = false;

const throwingProvider: GatewayProviderAdapter = {
  async complete() {
    throw new Error('complete should not run');
  },
  async *stream(input) {
    calls++;
    if (recovered) { yield { text: 'Recovered', provider: 'test', model: input.model, usage: { input_tokens: 1, output_tokens: 1 } }; return; }
    throw openRouterUpstreamError(
      402,
      JSON.stringify({ error: { message: 'Provider returned error', metadata: { raw: 'in_flight_budget_exhausted' } } }),
      '120',
    );
  },
};

function readSseEvents(body: string): Array<Record<string, unknown>> {
  return body
    .split('\n\n')
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const line = block.split('\n').find((item) => item.startsWith('data: '));
      if (!line) throw new Error(`Missing data line in SSE block: ${block}`);
      return JSON.parse(line.slice('data: '.length)) as Record<string, unknown>;
    });
}

beforeAll(async () => {
  const config = { ...createConfig(), OPENROUTER_API_KEY: 'synthetic-shared-cooldown-test' };
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  await prisma.managedProviderCooldown.deleteMany();
  app = await createApp({ config, prisma, gatewayProviderAdapter: throwingProvider });
  secondApp = await createApp({ config, prisma, gatewayProviderAdapter: throwingProvider });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, audit_events, rate_limit_buckets CASCADE');

  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'stream-error@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;

  const user = await prisma.user.findUnique({ where: { email: 'stream-error@example.com' }, include: { account: true } });
  const credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await credits.grant({ accountId: user!.account!.id, amount: 1000, reason: 'stream-error-test' });
});

afterAll(async () => {
  await app?.close();
  await secondApp?.close();
  await prisma?.$disconnect();
});

describe('gateway SSE upstream failures', () => {
  it('writes an error event instead of closing an empty HTTP 200 stream', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: { authorization: `Bearer ${token}` },
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'hello' }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');

    const events = readSseEvents(res.body);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      error: {
        type: 'api_error',
        code: 503,
        error_code: 'managed_provider_busy',
        recoverable: true,
        retry_after: 120,
      },
    });
  });
  it('refuses requests on another instance without another hold or upstream call, then resumes once expired', async () => {
    const before = await prisma.creditHold.count();
    const response = await secondApp.inject({ method: 'POST', url: '/ai/messages',
      headers: { authorization: `Bearer ${token}` },
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'hello' }] } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'managed_provider_busy', recoverable: true });
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(115);
    expect(calls).toBe(1);
    expect(await prisma.creditHold.count()).toBe(before);
    // Advance the shared deadline without sleeping: the DB clock is authoritative.
    await prisma.managedProviderCooldown.updateMany({ data: { until: new Date(0) } });
    recovered = true;
    const success = await secondApp.inject({ method: 'POST', url: '/ai/messages',
      headers: { authorization: `Bearer ${token}` },
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'hello' }] } });
    expect(success.statusCode).toBe(200);
    expect(success.body).toContain('Recovered');
    expect(calls).toBe(2);
    const holds = await prisma.creditHold.findMany();
    expect(holds.filter((h) => h.status === 'SETTLED')).toHaveLength(1);
    expect(holds.filter((h) => h.status === 'RELEASED')).toHaveLength(1);
  });

});
