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

const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    return {
      text: `Contract response for ${input.messages.at(-1)?.content ?? ''}`,
      provider: 'fake-provider',
      model: input.model,
      usage: { input_tokens: 7, output_tokens: 11 },
    };
  },
  async *stream(input) {
    yield { text: 'first ', provider: 'fake-provider', model: input.model };
    yield { text: 'second', provider: 'fake-provider', model: input.model };
    yield { provider: 'fake-provider', model: input.model, usage: { input_tokens: 7, output_tokens: 11 } };
  },
};

const auth = () => ({ authorization: `Bearer ${token}` });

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
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, gatewayProviderAdapter: fakeProvider });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, audit_events, rate_limit_buckets CASCADE');

  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'contract@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;

  const user = await prisma.user.findUnique({ where: { email: 'contract@example.com' }, include: { account: true } });
  userId = user!.id;
  const credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await credits.grant({ accountId: user!.account!.id, amount: 1000, reason: 'contract-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('Strata Desktop cloud contract', () => {
  it('documents the managed auth, model catalog, gateway, and agent policy endpoints', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json();

    expect(spec.paths['/v1/auth/me'].get.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths['/v1/models'].get.responses['200']).toBeDefined();
    expect(spec.paths['/v1/agents/policy'].get.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths['/v1/audit']).toBeUndefined();

    const gateway = spec.paths['/ai/messages'].post;
    expect(gateway.security).toEqual([{ bearerAuth: [] }]);
    expect(gateway.requestBody).toBeDefined();
    expect(gateway.responses['200']).toBeDefined();
    expect(gateway.responses['402']).toBeDefined();
    expect(gateway.responses['402'].content['application/json'].schema.properties.details).toBeDefined();
    expect(
      gateway.responses['402'].content['application/json'].schema.properties.details.properties.purchaseUrl,
    ).toBeDefined();
    expect(gateway.responses['403']).toBeDefined();
    expect(gateway.responses['429']).toBeDefined();
  });

  it('streams Anthropic-style SSE deltas and a final usage event for Strata Desktop', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'contract stream' }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');

    const events = readSseEvents(res.body);
    expect(events.map((event) => event.type)).toEqual([
      'content_block_delta',
      'content_block_delta',
      'message_delta',
    ]);
    expect(events[0]).toMatchObject({ delta: { type: 'text_delta', text: 'first ' } });
    expect(events[1]).toMatchObject({ delta: { type: 'text_delta', text: 'second' } });
    expect(events[2]).toMatchObject({ usage: { input_tokens: 7, output_tokens: 11 } });

    const event = await prisma.event.findFirst({
      where: { userId, type: 'chat_request' },
      orderBy: { createdAt: 'desc' },
    });
    expect(event).toMatchObject({ provider: 'fake-provider', model: 'anthropic/claude-sonnet-5.5', tokens: 18 });
    expect(JSON.stringify(event?.metadata)).not.toContain('contract stream');
  });
});
