import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { isAppError } from '../../src/core/errors.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService, type CreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

/**
 * Real Postgres is the only place the oversell race is real. Boots the app + a credits service over
 * the same DB, then fires concurrent holds to prove the guarded conditional update can't oversell,
 * and that the ledger reconciles (available + held == Σ ledger.amount).
 */
let app: FastifyInstance;
let prisma: Database;
let credits: CreditsService;

async function registerUser(email: string): Promise<{ token: string; userId: string; accountId: string }> {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email }, include: { account: true } });
  await clearStarter(user!.account!.id);
  return { token: res.json().accessToken, userId: user!.id, accountId: user!.account!.id };
}

/** Drops the signup starter credits so each test controls the balance explicitly (base 0). Keeps the
 * ledger reconciled by removing both the GRANT row and the balance it produced. */
async function clearStarter(accountId: string): Promise<void> {
  await prisma.creditLedger.deleteMany({ where: { accountId, refType: 'signup_starter' } });
  await prisma.creditBalance.updateMany({ where: { accountId }, data: { available: 0 } });
}

/** Direct account creation for cases that don't need a session token (keeps off the sensitive rate limit). */
async function createAccount(email: string): Promise<{ userId: string; accountId: string }> {
  const user = await prisma.user.create({ data: { email, account: { create: {} } }, include: { account: true } });
  return { userId: user.id, accountId: user.account!.id };
}

async function ledgerSum(accountId: string): Promise<number> {
  const agg = await prisma.creditLedger.aggregate({ where: { accountId }, _sum: { amount: true } });
  return agg._sum.amount ?? 0;
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('credits balance + ledger', () => {
  it('grants the one-off signup starter to a freshly registered user', async () => {
    // Register WITHOUT the clearStarter helper so we observe the real signup grant.
    const email = 'starter@example.com';
    const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
    expect(res.statusCode).toBe(201);
    const balance = await app.inject({
      method: 'GET',
      url: '/v1/credits/balance',
      headers: { authorization: `Bearer ${res.json().accessToken}` },
    });
    expect(balance.json()).toMatchObject({ available: 1000, tier: 'FREE', status: 'ok' });
  });

  it('reflects a grant in balance and ledger', async () => {
    const user = await registerUser('credits-a@example.com');
    await credits.grant({ accountId: user.accountId, amount: 1000, reason: 'test' });

    const balance = await app.inject({
      method: 'GET',
      url: '/v1/credits/balance',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(balance.statusCode).toBe(200);
    expect(balance.json()).toMatchObject({ available: 1000, held: 0, tier: 'FREE', monthlyCredits: 0 });

    const ledger = await app.inject({
      method: 'GET',
      url: '/v1/credits/ledger',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(ledger.statusCode).toBe(200);
    const body = ledger.json();
    expect(body.items[0]).toMatchObject({ type: 'GRANT', amount: 1000 });
    expect(body.nextCursor).toBeNull();
  });

  it('returns 402 when holding against an empty balance', async () => {
    const user = await createAccount('credits-empty@example.com');
    await expect(credits.hold(user.accountId, 10)).rejects.toSatisfy(
      (e: unknown) =>
        isAppError(e) &&
        e.statusCode === 402 &&
        e.code === 'insufficient_credits' &&
        (e.details as { purchaseUrl?: string }).purchaseUrl === TEST_PURCHASE_URL,
    );
  });

  it('caps overage settlement at the reserved hold without breaking ledger reconciliation', async () => {
    const user = await createAccount('credits-overage@example.com');
    await credits.grant({ accountId: user.accountId, amount: 100, reason: 'test' });
    const holdId = await credits.hold(user.accountId, 30, { refType: 'chat_request', refId: 'overage-1' });

    await credits.settle(holdId, 45);

    const balance = await credits.getBalance(user.userId);
    expect(balance).toMatchObject({ available: 70, held: 0, tier: 'FREE' });
    expect(balance.available + balance.held).toBe(await ledgerSum(user.accountId));
  });

  it('dedupes concurrent grants with the same idempotency ref at the database boundary', async () => {
    const user = await createAccount('credits-grant-race@example.com');
    const results = await Promise.all([
      credits.grant({ accountId: user.accountId, amount: 100, reason: 'invoice', refType: 'stripe_invoice', refId: 'in_race' }),
      credits.grant({ accountId: user.accountId, amount: 100, reason: 'invoice', refType: 'stripe_invoice', refId: 'in_race' }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    const balance = await credits.getBalance(user.userId);
    expect(balance).toMatchObject({ available: 100, held: 0, tier: 'FREE' });
    const grants = await prisma.creditLedger.findMany({
      where: { accountId: user.accountId, type: 'GRANT', refType: 'stripe_invoice', refId: 'in_race' },
    });
    expect(grants).toHaveLength(1);
  });
});

describe('concurrent holds never oversell', () => {
  it('admits exactly floor(balance/amount) holds and reconciles the ledger', async () => {
    const user = await createAccount('credits-race@example.com');
    await credits.grant({ accountId: user.accountId, amount: 100, reason: 'test' });

    // 8 concurrent holds of 25 against 100 credits → exactly 4 succeed, 4 get 402.
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => credits.hold(user.accountId, 25, { refType: 'chat_request', refId: `r${i}` })),
    );
    const holdIds = results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<string>).value);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(holdIds).toHaveLength(4);
    expect(rejected).toHaveLength(4);
    expect(rejected.every((r) => isAppError((r as PromiseRejectedResult).reason) && (r as PromiseRejectedResult).reason.statusCode === 402)).toBe(true);

    const afterHolds = await credits.getBalance(user.userId);
    expect(afterHolds.available + afterHolds.held).toBe(100); // no oversell

    // Settle two (actual 10 each), release one, leave one open.
    await credits.settle(holdIds[0]!, 10);
    await credits.settle(holdIds[1]!, 10);
    await credits.release(holdIds[2]!);

    const final = await credits.getBalance(user.userId);
    expect(final.available + final.held).toBe(await ledgerSum(user.accountId));
    expect(final).toMatchObject({ available: 55, held: 25, tier: 'FREE' });
  });
});

describe('feature-flags', () => {
  it('returns the seeded tier capabilities', async () => {
    const user = await registerUser('credits-ff@example.com');
    const res = await app.inject({
      method: 'GET',
      url: '/v1/features',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tier).toBe('FREE');
    expect(body.allowedModels).toContain('managed-plan');
    expect(body.monthlyCredits).toBe(0); // prepaid model: FREE has no monthly quota, only the one-off starter
  });
});

describe('OpenAPI contract', () => {
  it('documents the 402 envelope on the credits balance route', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.paths['/v1/credits/balance'].get.responses['402']).toBeDefined();
    const balance402 = spec.paths['/v1/credits/balance'].get.responses['402'];
    expect(balance402.content['application/json'].schema.properties.details).toBeDefined();
    expect(
      balance402.content['application/json'].schema.properties.details.properties.purchaseUrl,
    ).toBeDefined();
  });
});
