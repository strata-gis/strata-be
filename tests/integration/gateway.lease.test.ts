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
  it('admits eight calls, rejects the ninth, and admits another after release', async () => {
    const repository = createProviderLeaseRepository(db);
    const apiKey = `synthetic-${crypto.randomUUID()}`;
    const leases = createProviderLeaseService({ repository, apiKey });
    const held = Array.from({ length: 8 }, () => crypto.randomUUID());
    for (const requestId of held) await leases.acquire(requestId);
    const ninth = crypto.randomUUID();
    await expect(leases.acquire(ninth)).rejects.toMatchObject({
      code: 'managed_provider_busy', recoverable: true, retryAfter: 15,
    });
    await leases.release(held[0]!);
    await leases.acquire(ninth);
    for (const requestId of [...held.slice(1), ninth]) await leases.release(requestId);
  });
});
