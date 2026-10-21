import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createProviderCooldownRepository } from '../../src/modules/gateway/gateway.cooldown.repository.js';
import { createProviderCooldownService, managedProviderKey } from '../../src/modules/gateway/gateway.cooldown.service.js';
import { openRouterUpstreamError } from '../../src/modules/gateway/gateway.provider-errors.js';
import { createGatewayService } from '../../src/modules/gateway/gateway.service.js';

let db: Database;
beforeAll(() => {
  const config = createConfig();
  if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) throw new Error('Dedicated test DB required');
  db = createPrisma(config.DATABASE_URL);
});
afterAll(async () => db?.$disconnect());
describe('shared provider cooldown', () => {
  it('shares a deadline across instances, never shortens it, and isolates credential rotations', async () => {
    const repository = createProviderCooldownRepository(db);
    const apiKey = `synthetic-${crypto.randomUUID()}`;
    const a = createProviderCooldownService({ repository, apiKey, alert: () => {} });
    const b = createProviderCooldownService({ repository, apiKey, alert: () => {} });
    await a.check();
    const error = openRouterUpstreamError(402, JSON.stringify({ error: { metadata: { reason: 'in_flight_budget_exhausted' } } }), '120');
    await a.record(error);
    await b.record({ ...error, code: error.code, retryAfter: 1 });
    await expect(b.check()).rejects.toMatchObject({ code: 'managed_provider_busy', retryAfter: 120 });
    const rotated = createProviderCooldownService({ repository, apiKey: `${apiKey}-rotated`, alert: () => {} });
    await rotated.check();
    await repository.defer('synthetic-expired', -1);
    expect(await repository.remaining('synthetic-expired')).toEqual([]);
  });

  it('blocks later calls for 15 minutes after a funding failure and clears only that cooldown', async () => {
    const repository = createProviderCooldownRepository(db);
    const apiKey = `synthetic-${crypto.randomUUID()}`;
    const cooldown = createProviderCooldownService({ repository, apiKey, alert: () => {} });
    const funding = openRouterUpstreamError(402, JSON.stringify({ error: { metadata: { limit_source: 'openrouter_credits' } } }), null);
    await cooldown.record(funding);
    await expect(cooldown.check()).rejects.toMatchObject({
      code: 'managed_provider_funding_required', recoverable: false, retryAfter: 900,
    });
    const hold = { called: false };
    const service = createGatewayService({
      cooldown,
      provider: { async complete() { throw new Error('upstream should not be called'); } },
      creditsService: {
        resolveAccountId: async () => 'acc',
        affordableOutputTokens: async () => 128,
        quoteCredits: async () => 1,
        hold: async () => { hold.called = true; return 'hold'; },
        release: async () => undefined,
        settle: async () => undefined,
      } as never,
      featureFlagsService: { getFeatures: async () => ({ allowedModels: ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], allowedTools: [], rateLimitPerMin: 60 }) } as never,
      rateLimitRepository: { hit: async () => ({ allowed: true, retryAfterSeconds: 0 }) } as never,
      eventsService: { ingest: async () => undefined },
      authorizeWorkspace: (async () => ({ role: 'owner', workspace: { id: 'ws' } })) as never,
    });
    await expect(service.prepare({ id: 'user', email: 'cooldown@example.test', tier: 'FREE', status: 'ACTIVE' } as never, {
      model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'hello' }],
    })).rejects.toMatchObject({ code: 'managed_provider_funding_required' });
    expect(hold.called).toBe(false);
    await repository.clearFunding(managedProviderKey(apiKey));
    await cooldown.check();
  });
});
