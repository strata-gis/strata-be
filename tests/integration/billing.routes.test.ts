import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type Stripe from 'stripe';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createRedisConnection } from '../../src/core/queue.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import { createBillingRepository } from '../../src/modules/billing/billing.repository.js';
import { createBillingEventProcessor } from '../../src/modules/billing/billing.webhook.js';

/**
 * Billing over HTTP with a fake Stripe client and inline webhook processing (onWebhookEnqueue runs
 * the worker processor synchronously against the real DB). Proves: checkout creates a customer,
 * invoice.paid grants the tier credits exactly once (idempotent on duplicate event), a completed
 * checkout raises the tier, and a bad signature is rejected.
 */
let app: FastifyInstance;
let prisma: Database;
let redis: ReturnType<typeof createRedisConnection>;

let customerSeq = 0;
const fakeStripe = {
  customers: { create: async () => ({ id: `cus_${++customerSeq}` }) },
  checkout: { sessions: { create: async () => ({ url: 'https://stripe.test/checkout' }) } },
  billingPortal: { sessions: { create: async () => ({ url: 'https://stripe.test/portal' }) } },
  webhooks: {
    constructEvent: (payload: Buffer | string, signature: string) => {
      if (signature === 'bad') throw new Error('invalid signature');
      return JSON.parse(payload.toString());
    },
  },
} as unknown as Stripe;

const webhook = (event: unknown, signature = 'good') =>
  app.inject({
    method: 'POST',
    url: '/v1/billing/webhook',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    payload: JSON.stringify(event),
  });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  redis = createRedisConnection(config.REDIS_URL);
  await redis.flushdb(); // reset shared rate-limit/state so reruns within a minute stay isolated
  const creditsService = createCreditsService({ repo: createCreditsRepository(prisma), prisma });
  const processBillingEvent = createBillingEventProcessor({ repo: createBillingRepository(prisma), creditsService });
  app = await createApp({
    config,
    prisma,
    redis,
    stripe: fakeStripe,
    onWebhookEnqueue: (job) => processBillingEvent(job),
  });
  // processed_webhook_events has no FK to users, so it survives TRUNCATE ... users CASCADE; clear it
  // too or a prior run's event id would be deduped and skip processing.
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, processed_webhook_events CASCADE');
  // PRO must be purchasable — give it a (placeholder) Stripe price for the test.
  await prisma.plan.update({ where: { tier: 'PRO' }, data: { stripePriceId: 'price_pro_test' } });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  redis?.disconnect();
});

async function registerUser(email: string) {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email }, include: { account: true } });
  return { token: res.json().accessToken as string, accountId: user!.account!.id };
}

describe('billing', () => {
  it('runs checkout → invoice.paid grant (idempotent) → tier upgrade end-to-end', async () => {
    const user = await registerUser('billing@example.com');

    // 1. Checkout creates a Stripe customer and a subscription row.
    const checkout = await app.inject({
      method: 'POST',
      url: '/v1/billing/checkout',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { tier: 'PRO' },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().url).toBe('https://stripe.test/checkout');

    const sub = await prisma.subscription.findUnique({ where: { accountId: user.accountId } });
    expect(sub?.stripeCustomerId).toMatch(/^cus_/);
    const customerId = sub!.stripeCustomerId;
    const proPlan = await prisma.plan.findUnique({ where: { tier: 'PRO' } });
    const expectedGrant = proPlan!.monthlyCredits;

    // 2. invoice.paid grants the PRO monthly credits.
    const invoiceEvent = {
      id: 'evt_invoice_1',
      type: 'invoice.paid',
      data: { object: { id: 'in_test_1', customer: customerId } },
    };
    const first = await webhook(invoiceEvent);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ received: true });

    const balanceAfterGrant = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceAfterGrant?.available).toBe(expectedGrant);

    // 3. Replaying the same event is idempotent: one processed row, balance unchanged.
    const replay = await webhook(invoiceEvent);
    expect(replay.statusCode).toBe(200);
    const processed = await prisma.processedWebhookEvent.findMany({ where: { eventId: 'evt_invoice_1' } });
    expect(processed).toHaveLength(1);
    const balanceAfterReplay = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceAfterReplay?.available).toBe(expectedGrant);

    // 4. checkout.session.completed raises Account.tier to PRO.
    const completedEvent = {
      id: 'evt_checkout_1',
      type: 'checkout.session.completed',
      data: { object: { customer: customerId, subscription: 'sub_test_1', metadata: { accountId: user.accountId, tier: 'PRO' } } },
    };
    expect((await webhook(completedEvent)).statusCode).toBe(200);
    const account = await prisma.account.findUnique({ where: { id: user.accountId } });
    expect(account?.tier).toBe('PRO');

    // 5. Subscription endpoint reflects the active PRO subscription.
    const subRes = await app.inject({
      method: 'GET',
      url: '/v1/billing/subscription',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.json()).toMatchObject({ status: 'ACTIVE', tier: 'PRO' });
  });

  it('rejects a webhook with an invalid signature (400)', async () => {
    const res = await webhook({ id: 'evt_bad', type: 'invoice.paid', data: { object: {} } }, 'bad');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_signature');
  });
});
