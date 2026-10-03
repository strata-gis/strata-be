import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createProviderCooldownRepository } from '../../src/modules/gateway/gateway.cooldown.repository.js';
import { createProviderCooldownService } from '../../src/modules/gateway/gateway.cooldown.service.js';
import { openRouterUpstreamError } from '../../src/modules/gateway/gateway.provider-errors.js';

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
});
