import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService, type CreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

/**
 * /v1/tools/web-fetch over the real app + Postgres with the deterministic local-test provider:
 * proves the auth gate, the flat credits charge (hold→settle→ledger), truncation, and URL rejection.
 */
let app: FastifyInstance;
let prisma: Database;
let credits: CreditsService;

async function registerUser(email: string): Promise<{ token: string; userId: string; accountId: string }> {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email }, include: { account: true } });
  // Drop signup starter credits so the test controls the balance explicitly (base 0), ledger reconciled.
  await prisma.creditLedger.deleteMany({ where: { accountId: user!.account!.id, refType: 'signup_starter' } });
  await prisma.creditBalance.updateMany({ where: { accountId: user!.account!.id }, data: { available: 0 } });
  return { token: res.json().accessToken, userId: user!.id, accountId: user!.account!.id };
}

function webFetch(token: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: '/v1/tools/web-fetch',
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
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

describe('POST /v1/tools/web-fetch', () => {
  it('rejects unauthenticated requests', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/tools/web-fetch', payload: { url: 'https://example.com' } });
    expect(res.statusCode).toBe(401);
  });

  it('returns 402 when the account has no credits', async () => {
    const user = await registerUser('fetch-broke@example.com');
    const res = await webFetch(user.token, { url: 'https://example.com/page' });
    expect(res.statusCode).toBe(402);
    expect(res.json()).toMatchObject({
      error: 'insufficient_credits',
      statusCode: 402,
      details: { purchaseUrl: TEST_PURCHASE_URL },
    });
    expect(res.json().message).toContain(TEST_PURCHASE_URL);
  });

  it('fetches a page, charges flat credits, and records the debit in the ledger', async () => {
    const user = await registerUser('fetch-ok@example.com');
    await credits.grant({ accountId: user.accountId, amount: 100, reason: 'test' });

    const res = await webFetch(user.token, { url: 'https://example.com/page' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ tool: 'web_fetch', url: 'https://example.com/page', truncated: false });
    expect(body.title).toContain('example.com');
    expect(body.content).toContain('# Local fetch result');
    expect(body.creditsCharged).toBeGreaterThan(0);

    const balance = await credits.getBalance(user.userId);
    expect(balance.available).toBe(100 - body.creditsCharged);
    expect(balance.held).toBe(0);
    const debit = await prisma.creditLedger.findFirst({ where: { accountId: user.accountId, type: 'DEBIT' } });
    expect(debit).toMatchObject({ amount: -body.creditsCharged, refType: 'tool_request' });
  });

  it('truncates content to the requested token budget', async () => {
    const user = await registerUser('fetch-trunc@example.com');
    await credits.grant({ accountId: user.accountId, amount: 100, reason: 'test' });

    const res = await webFetch(user.token, { url: 'https://example.com/long', maxTokens: 100 });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.truncated).toBe(true);
    expect(body.content.length).toBeLessThanOrEqual(100 * 4);
  });

  it('rejects non-http(s) URLs without charging', async () => {
    const user = await registerUser('fetch-badurl@example.com');
    await credits.grant({ accountId: user.accountId, amount: 100, reason: 'test' });

    const res = await webFetch(user.token, { url: 'file:///etc/passwd' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_url');
    const balance = await credits.getBalance(user.userId);
    expect(balance.available).toBe(100);
  });
});
