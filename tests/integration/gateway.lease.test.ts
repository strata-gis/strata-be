import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createProviderLeaseRepository } from '../../src/modules/gateway/gateway.lease.repository.js';
import { createProviderLeaseService } from '../../src/modules/gateway/gateway.lease.service.js';

let db: Database;
beforeAll(() => {
  const config = createConfig();
  if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) throw new Error('Dedicated test DB required');
  db = createPrisma(config.DATABASE_URL);
});
afterAll(async () => db?.$disconnect());

describe('shared provider in-flight leases', () => {
  it('admits two Opus calls, rejects the third, and admits another after release', async () => {
    const repository = createProviderLeaseRepository(db);
    const apiKey = `synthetic-${crypto.randomUUID()}`;
    const leases = createProviderLeaseService({ repository, apiKey });
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const third = crypto.randomUUID();
    await leases.acquire('anthropic/claude-opus-4.7', first);
    await leases.acquire('anthropic/claude-opus-4.7', second);
    await expect(leases.acquire('anthropic/claude-opus-4.7', third)).rejects.toMatchObject({
      code: 'managed_provider_busy', recoverable: true, retryAfter: 15,
    });
    await leases.release(first);
    await leases.acquire('anthropic/claude-opus-4.7', third);
    await leases.release(second);
    await leases.release(third);
  });

  it('does not let Opus slots consume the pool used by other models', async () => {
    const repository = createProviderLeaseRepository(db);
    const apiKey = `synthetic-${crypto.randomUUID()}`;
    const leases = createProviderLeaseService({ repository, apiKey });
    const opus = [crypto.randomUUID(), crypto.randomUUID()];
    await leases.acquire('anthropic/claude-opus-4.7', opus[0]!);
    await leases.acquire('anthropic/claude-opus-4.7', opus[1]!);
    const standard = crypto.randomUUID();
    await leases.acquire('anthropic/claude-sonnet-4.6', standard);
    await leases.release(opus[0]!);
    await leases.release(opus[1]!);
    await leases.release(standard);
  });
});
