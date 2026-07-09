import { describe, expect, it } from 'vitest';
import { createBillingEventProcessor } from '../../src/modules/billing/billing.webhook.js';

function makeHarness(accountTier: string = 'FREE') {
  const calls = { updateSubscription: [] as any[], setAccountTier: [] as any[], grants: [] as any[] };
  const repo = {
    async updateSubscription(accountId: string, data: any) {
      calls.updateSubscription.push({ accountId, data });
      return null;
    },
    async setAccountTier(accountId: string, tier: string) {
      calls.setAccountTier.push({ accountId, tier });
      return null;
    },
    async findAccountById(accountId: string) {
      return accountId === 'acc1' ? { id: 'acc1', tier: accountTier } : null;
    },
    async findSubscriptionByCustomer(customer: string) {
      return customer === 'cus_1' ? { accountId: 'acc1', tier: 'PRO' } : null;
    },
    async findPlanByTier(tier: string) {
      // priceCents drives credit top-ups (€20 → 20 000 credits at the peg); monthlyCredits drives
      // the legacy subscription invoice.paid grant.
      return tier === 'PRO' ? { priceCents: 2000, monthlyCredits: 5_000_000 } : null;
    },
  };
  const creditsService = {
    async grant(input: any) {
      calls.grants.push(input);
      return true;
    },
  };
  const process = createBillingEventProcessor({ repo: repo as never, creditsService: creditsService as never });
  return { process, calls };
}

describe('billing event processor', () => {
  it('checkout.session.completed raises the tier and activates the subscription', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_1',
      type: 'checkout.session.completed',
      object: { customer: 'cus_1', subscription: 'sub_1', metadata: { accountId: 'acc1', tier: 'PRO' } },
    });
    expect(calls.setAccountTier).toEqual([{ accountId: 'acc1', tier: 'PRO' }]);
    expect(calls.updateSubscription[0]).toMatchObject({ accountId: 'acc1', data: { status: 'ACTIVE', tier: 'PRO' } });
  });

  it('invoice.paid grants the tier monthly credits with an idempotency ref', async () => {
    const { process, calls } = makeHarness();
    await process({ eventId: 'evt_2', type: 'invoice.paid', object: { id: 'in_1', customer: 'cus_1' } });
    expect(calls.grants).toEqual([
      { accountId: 'acc1', amount: 5_000_000, reason: 'stripe_invoice', refType: 'stripe_invoice', refId: 'in_1' },
    ]);
  });

  it('customer.subscription.updated syncs the mapped status', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_3',
      type: 'customer.subscription.updated',
      object: { customer: 'cus_1', status: 'past_due', current_period_end: 1_900_000_000 },
    });
    expect(calls.updateSubscription[0].data.status).toBe('PAST_DUE');
    expect(calls.updateSubscription[0].data.currentPeriodEnd).toBeInstanceOf(Date);
  });

  it('customer.subscription.deleted downgrades the account to FREE', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_4',
      type: 'customer.subscription.deleted',
      object: { customer: 'cus_1', status: 'active' },
    });
    expect(calls.updateSubscription[0].data).toMatchObject({ status: 'CANCELED', tier: 'FREE' });
    expect(calls.setAccountTier).toEqual([{ accountId: 'acc1', tier: 'FREE' }]);
  });

  it('ignores unknown events and unmapped customers', async () => {
    const { process, calls } = makeHarness();
    await process({ eventId: 'e', type: 'payment_intent.created', object: {} });
    await process({ eventId: 'e2', type: 'invoice.paid', object: { id: 'in_2', customer: 'cus_unknown' } });
    expect(calls.grants).toHaveLength(0);
    expect(calls.updateSubscription).toHaveLength(0);
  });

  it('checkout.session.completed for a bank-transfer top-up does not raise the tier', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_bt_1',
      type: 'checkout.session.completed',
      object: {
        id: 'cs_bt_1',
        customer: 'cus_1',
        metadata: { accountId: 'acc1', tier: 'PRO', kind: 'credit_topup_bank_transfer' },
      },
    });
    expect(calls.updateSubscription).toHaveLength(0);
    expect(calls.setAccountTier).toHaveLength(0);
    expect(calls.grants).toHaveLength(0);
  });

  it('checkout.session.async_payment_succeeded grants pegged credits and unlocks a FREE account', async () => {
    const { process, calls } = makeHarness('FREE');
    await process({
      eventId: 'evt_bt_2',
      type: 'checkout.session.async_payment_succeeded',
      object: {
        id: 'cs_bt_1',
        customer: 'cus_1',
        metadata: { accountId: 'acc1', tier: 'PRO', kind: 'credit_topup_bank_transfer' },
      },
    });
    expect(calls.grants).toEqual([
      {
        accountId: 'acc1',
        amount: 20_000, // creditsForCents(2000) at the €0.001/credit peg
        reason: 'stripe_bank_transfer',
        refType: 'stripe_checkout_session',
        refId: 'cs_bt_1',
      },
    ]);
    // first purchase unlocks Standard/Pro by bumping FREE → PRO (never a subscription change)
    expect(calls.setAccountTier).toEqual([{ accountId: 'acc1', tier: 'PRO' }]);
    expect(calls.updateSubscription).toHaveLength(0);
  });

  it('a top-up does not downgrade or re-bump an already-paid account', async () => {
    const { process, calls } = makeHarness('PRO');
    await process({
      eventId: 'evt_bt_5',
      type: 'checkout.session.async_payment_succeeded',
      object: {
        id: 'cs_bt_3',
        customer: 'cus_1',
        metadata: { accountId: 'acc1', tier: 'PRO', kind: 'credit_topup_bank_transfer' },
      },
    });
    expect(calls.grants).toHaveLength(1);
    expect(calls.setAccountTier).toHaveLength(0); // already ≥ PRO, left untouched
  });

  it('checkout.session.completed for a card top-up grants metadata credits and unlocks', async () => {
    const { process, calls } = makeHarness('FREE');
    await process({
      eventId: 'evt_card_1',
      type: 'checkout.session.completed',
      object: {
        id: 'cs_card_1',
        customer: 'cus_1',
        metadata: { accountId: 'acc1', kind: 'credit_topup_card', credits: '50000' },
      },
    });
    expect(calls.grants).toEqual([
      {
        accountId: 'acc1',
        amount: 50_000,
        reason: 'stripe_card_topup',
        refType: 'stripe_checkout_session',
        refId: 'cs_card_1',
      },
    ]);
    expect(calls.setAccountTier).toEqual([{ accountId: 'acc1', tier: 'PRO' }]);
    expect(calls.updateSubscription).toHaveLength(0); // card top-up is not a subscription
  });

  it('checkout.session.async_payment_succeeded ignores sessions without the bank-transfer kind', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_bt_3',
      type: 'checkout.session.async_payment_succeeded',
      object: { id: 'cs_sub_1', customer: 'cus_1', metadata: { accountId: 'acc1', tier: 'PRO' } },
    });
    expect(calls.grants).toHaveLength(0);
  });

  it('checkout.session.async_payment_failed is a no-op', async () => {
    const { process, calls } = makeHarness();
    await process({
      eventId: 'evt_bt_4',
      type: 'checkout.session.async_payment_failed',
      object: { id: 'cs_bt_2', customer: 'cus_1', metadata: { accountId: 'acc1', tier: 'PRO', kind: 'credit_topup_bank_transfer' } },
    });
    expect(calls.grants).toHaveLength(0);
  });
});
