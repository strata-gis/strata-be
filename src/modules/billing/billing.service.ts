import type Stripe from 'stripe';
import type { AppConfig } from '../../core/config.js';
import { badRequest, notFound } from '../../core/errors.js';
import type { BillingWebhookTask } from '../../core/tasks.js';
import type { Tier } from '../../generated/prisma/index.js';
import type { BillingRepository } from './billing.repository.js';

export interface BillingServiceDeps {
  repo: BillingRepository;
  stripe: Stripe | null;
  config: Pick<AppConfig, 'BILLING_SUCCESS_URL' | 'BILLING_CANCEL_URL' | 'STRIPE_WEBHOOK_SECRET'>;
  enqueueWebhook: (job: BillingWebhookTask) => Promise<void>;
}

/**
 * Billing business logic: Stripe Checkout/Portal session creation, subscription read, and webhook
 * ingest (verify signature → idempotency insert → enqueue). Heavy event processing runs async in
 * the worker (see billing.webhook.ts). Stripe is injected (DI) so tests pass a fake.
 */
export function createBillingService(deps: BillingServiceDeps) {
  const { repo, stripe, config, enqueueWebhook } = deps;

  function requireStripe(): Stripe {
    if (!stripe) {
      throw badRequest('Billing is not configured', 'billing_not_configured');
    }
    return stripe;
  }

  async function resolveAccount(userId: string): Promise<{ id: string; tier: Tier }> {
    const account = await repo.findAccountByUserId(userId);
    if (!account) {
      throw notFound('Account not found', 'account_not_found');
    }
    return account;
  }

  async function ensureCustomer(accountId: string): Promise<string> {
    const existing = await repo.findSubscriptionByAccount(accountId);
    if (existing?.stripeCustomerId) {
      return existing.stripeCustomerId;
    }
    const customer = await requireStripe().customers.create({ metadata: { accountId } });
    await repo.upsertCustomer(accountId, customer.id);
    return customer.id;
  }

  return {
    async createCheckout(userId: string, tier: Tier): Promise<{ url: string }> {
      const stripeClient = requireStripe();
      const account = await resolveAccount(userId);
      const plan = await repo.findPlanByTier(tier);
      if (!plan?.stripePriceId) {
        throw badRequest(`Tier ${tier} is not purchasable`, 'plan_not_purchasable');
      }
      const customer = await ensureCustomer(account.id);
      // Persist the intended tier now so invoice.paid grants the right amount regardless of the
      // order Stripe delivers checkout.session.completed vs invoice.paid.
      await repo.updateSubscription(account.id, { tier });
      const session = await stripeClient.checkout.sessions.create({
        mode: 'subscription',
        customer,
        line_items: [{ price: plan.stripePriceId, quantity: 1 }],
        success_url: config.BILLING_SUCCESS_URL,
        cancel_url: config.BILLING_CANCEL_URL,
        metadata: { accountId: account.id, tier },
      });
      if (!session.url) {
        throw badRequest('Stripe did not return a checkout URL', 'checkout_failed');
      }
      return { url: session.url };
    },

    async createPortal(userId: string): Promise<{ url: string }> {
      const stripeClient = requireStripe();
      const account = await resolveAccount(userId);
      const customer = await ensureCustomer(account.id);
      const session = await stripeClient.billingPortal.sessions.create({
        customer,
        return_url: config.BILLING_SUCCESS_URL,
      });
      return { url: session.url };
    },

    async getSubscription(userId: string) {
      const account = await resolveAccount(userId);
      const sub = await repo.findSubscriptionByAccount(account.id);
      if (!sub) {
        return { status: 'none', tier: account.tier, currentPeriodEnd: null };
      }
      return {
        status: sub.status,
        tier: sub.tier,
        currentPeriodEnd: sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
      };
    },

    /** Verify the Stripe signature, dedupe by event id, and enqueue for async processing. */
    async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<{ received: boolean }> {
      const stripeClient = requireStripe();
      if (!signature) {
        throw badRequest('Missing Stripe signature', 'invalid_signature');
      }
      let event: Stripe.Event;
      try {
        event = stripeClient.webhooks.constructEvent(rawBody, signature, config.STRIPE_WEBHOOK_SECRET ?? '');
      } catch {
        throw badRequest('Invalid Stripe signature', 'invalid_signature');
      }
      try {
        await repo.recordWebhookEvent(event.id, event.type);
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') {
          return { received: true }; // already accepted — idempotent
        }
        throw error;
      }
      await enqueueWebhook({ eventId: event.id, type: event.type, object: event.data.object });
      return { received: true };
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
