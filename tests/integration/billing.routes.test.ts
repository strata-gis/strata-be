import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';

/**
 * Billing over HTTP with a fake Stripe client and the local Cloud Tasks adapter. Proves: checkout
 * creates a customer, webhook enqueue/drain grants tier credits exactly once, checkout completion
 * raises the tier, and a bad signature is rejected.
 */
let app: FastifyInstance;
let prisma: Database;
let taskQueue: LocalTaskQueue;

let customerSeq = 0;
const staleCustomerIds = new Set<string>();

const fakeStripe = {
  customers: {
    create: async () => ({ id: `cus_${++customerSeq}` }),
    retrieve: async (id: string) => {
      if (staleCustomerIds.has(id)) {
        const err = new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          message: `No such customer: '${id}'`,
        });
        err.code = 'resource_missing';
        throw err;
      }
      return { id };
    },
  },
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
  taskQueue = createLocalTaskQueue(config);
  app = await createApp({
    config,
    prisma,
    stripe: fakeStripe,
    taskQueue,
  });
  // processed_webhook_events has no FK to users, so it survives TRUNCATE ... users CASCADE; clear it
  // too or a prior run's event id would be deduped and skip processing.
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, processed_webhook_events, rate_limit_buckets CASCADE');
  // PRO must be purchasable — give it a (placeholder) Stripe price for the test.
  await prisma.plan.update({ where: { tier: 'PRO' }, data: { stripePriceId: 'price_pro_test' } });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function registerUser(email: string) {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email }, include: { account: true } });
  // Drop signup starter credits so top-up/grant assertions start from a base of 0.
  await prisma.creditLedger.deleteMany({ where: { accountId: user!.account!.id, refType: 'signup_starter' } });
  await prisma.creditBalance.updateMany({ where: { accountId: user!.account!.id }, data: { available: 0 } });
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
    expect(taskQueue.pendingCount()).toBe(1);
    await taskQueue.drain(app);

    const balanceAfterGrant = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceAfterGrant?.available).toBe(expectedGrant);

    // 3. Replaying the same event is idempotent: one processed row, balance unchanged.
    const replay = await webhook(invoiceEvent);
    expect(replay.statusCode).toBe(200);
    expect(taskQueue.pendingCount()).toBe(0);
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
    expect(taskQueue.pendingCount()).toBe(1);
    await taskQueue.drain(app);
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

    // 6. Cancellation downgrades the account and subscription mirror back to FREE.
    const deletedEvent = {
      id: 'evt_deleted_1',
      type: 'customer.subscription.deleted',
      data: { object: { customer: customerId, status: 'active' } },
    };
    expect((await webhook(deletedEvent)).statusCode).toBe(200);
    await taskQueue.drain(app);
    const downgraded = await prisma.account.findUnique({ where: { id: user.accountId } });
    expect(downgraded?.tier).toBe('FREE');

    const canceledSub = await app.inject({
      method: 'GET',
      url: '/v1/billing/subscription',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(canceledSub.statusCode).toBe(200);
    expect(canceledSub.json()).toMatchObject({ status: 'CANCELED', tier: 'FREE' });
  });

  it('GET /plans lists only purchasable plans (priceCents > 0), cheapest first', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/billing/plans' });
    expect(res.statusCode).toBe(200);
    const { plans } = res.json();
    expect(plans.map((p: { tier: string }) => p.tier)).toEqual(['PRO', 'ULTRA']);
    expect(plans[0]).toMatchObject({ tier: 'PRO', priceCents: 2000, monthlyCredits: 20_000 });
  });

  it('buys a credit pack via bank transfer: checkout is a no-op until funds land, then tops up and unlocks tier', async () => {
    const user = await registerUser('bank-transfer@example.com');

    const checkout = await app.inject({
      method: 'POST',
      url: '/v1/billing/checkout/bank-transfer',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { tier: 'PRO' },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().url).toBe('https://stripe.test/checkout');

    const sub = await prisma.subscription.findUnique({ where: { accountId: user.accountId } });
    const customerId = sub!.stripeCustomerId;
    const proPlan = await prisma.plan.findUnique({ where: { tier: 'PRO' } });

    // checkout.session.completed fires immediately for bank transfers but funds have not landed yet.
    const completedEvent = {
      id: 'evt_bt_completed_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_bt_1',
          customer: customerId,
          metadata: { accountId: user.accountId, tier: 'PRO', kind: 'credit_topup_bank_transfer' },
        },
      },
    };
    expect((await webhook(completedEvent)).statusCode).toBe(200);
    await taskQueue.drain(app);
    const balanceBeforeFunds = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceBeforeFunds?.available ?? 0).toBe(0);
    const accountBeforeFunds = await prisma.account.findUnique({ where: { id: user.accountId } });
    expect(accountBeforeFunds?.tier).toBe('FREE'); // a credit top-up never upgrades the tier

    // Funds arrive days later.
    const asyncSucceeded = {
      id: 'evt_bt_async_1',
      type: 'checkout.session.async_payment_succeeded',
      data: {
        object: {
          id: 'cs_bt_1',
          customer: customerId,
          metadata: { accountId: user.accountId, tier: 'PRO', kind: 'credit_topup_bank_transfer' },
        },
      },
    };
    expect((await webhook(asyncSucceeded)).statusCode).toBe(200);
    await taskQueue.drain(app);
    const balanceAfterFunds = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceAfterFunds?.available).toBe(proPlan!.monthlyCredits);
    const accountAfterFunds = await prisma.account.findUnique({ where: { id: user.accountId } });
    expect(accountAfterFunds?.tier).toBe('PRO'); // first purchase unlocks Standard/Pro (FREE → PRO)

    // Replaying the same async event is idempotent (refType+refId dedupe on the checkout session id).
    expect((await webhook(asyncSucceeded)).statusCode).toBe(200);
    await taskQueue.drain(app);
    const balanceAfterReplay = await prisma.creditBalance.findUnique({ where: { accountId: user.accountId } });
    expect(balanceAfterReplay?.available).toBe(proPlan!.monthlyCredits);
  });

  it('rejects a webhook with an invalid signature (400)', async () => {
    const res = await webhook({ id: 'evt_bad', type: 'invoice.paid', data: { object: {} } }, 'bad');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_signature');
  });

  it('rejects direct internal task calls without task authentication', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/internal/tasks/billing-webhook',
      payload: { eventId: 'evt_direct', type: 'invoice.paid', object: {} },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('invalid_task_auth');
  });

  it('recreates a stale Stripe customer and completes card top-up checkout', async () => {
    const user = await registerUser('stale-customer@example.com');

    await prisma.subscription.create({
      data: { accountId: user.accountId, stripeCustomerId: 'cus_stale_old_account' },
    });
    staleCustomerIds.add('cus_stale_old_account');

    const checkout = await app.inject({
      method: 'POST',
      url: '/v1/billing/checkout/topup',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { amountCents: 2000 },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().url).toBe('https://stripe.test/checkout');

    const sub = await prisma.subscription.findUnique({ where: { accountId: user.accountId } });
    expect(sub?.stripeCustomerId).toMatch(/^cus_\d+$/);
    expect(sub?.stripeCustomerId).not.toBe('cus_stale_old_account');
  });

  it('does not expose raw Stripe error messages to the client', async () => {
    const user = await registerUser('stripe-error@example.com');
    await prisma.subscription.create({
      data: { accountId: user.accountId, stripeCustomerId: 'cus_stale_old_account' },
    });
    staleCustomerIds.add('cus_stale_old_account');

    const failingStripe = {
      ...fakeStripe,
      checkout: {
        sessions: {
          create: async () => {
            const err = new Stripe.errors.StripeInvalidRequestError({
              type: 'invalid_request_error',
              message: "No such customer: 'cus_secret'",
            });
            err.code = 'resource_missing';
            throw err;
          },
        },
      },
    } as unknown as Stripe;

    const errorApp = await createApp({
      config: createConfig(),
      prisma,
      stripe: failingStripe,
      taskQueue,
    });

    const res = await errorApp.inject({
      method: 'POST',
      url: '/v1/billing/checkout/topup',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { amountCents: 2000 },
    });
    await errorApp.close();

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'checkout_failed',
      message: 'Impossibile avviare il pagamento. Riprova tra poco.',
    });
    expect(res.body).not.toContain('cus_');
  });

  it('returns 503 when webhook enqueue fails so Stripe can retry', async () => {
    const failingQueue = {
      enqueue: async () => {
        throw new Error('PERMISSION_DENIED: iam.serviceAccounts.actAs');
      },
    };

    const failApp = await createApp({
      config: createConfig(),
      prisma,
      stripe: fakeStripe,
      taskQueue: failingQueue,
    });

    const eventId = `evt_enqueue_fail_${Date.now()}`;
    const res = await failApp.inject({
      method: 'POST',
      url: '/v1/billing/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': 'good' },
      payload: JSON.stringify({
        id: eventId,
        type: 'checkout.session.completed',
        data: { object: { metadata: { accountId: 'acct_test', kind: 'credit_topup_card', credits: '1000' } } },
      }),
    });
    await failApp.close();

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      error: 'task_enqueue_failed',
      message: 'Unable to queue webhook for processing',
    });
  });
});
