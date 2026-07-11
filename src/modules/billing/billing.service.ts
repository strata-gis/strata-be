import Stripe from 'stripe';
import type { AppConfig } from '../../core/config.js';
import { badRequest, notFound, serviceUnavailable } from '../../core/errors.js';
import type { BillingWebhookTask } from '../../core/tasks.js';
import type { Plan, Tier } from '../../generated/prisma/index.js';
import { creditsForCents, MIN_TOPUP_EUR_CENTS } from '../credits/credit-economics.js';
import type { BillingRepository } from './billing.repository.js';

export interface BillingServiceDeps {
  repo: BillingRepository;
  stripe: Stripe | null;
  config: Pick<AppConfig, 'BILLING_SUCCESS_URL' | 'BILLING_CANCEL_URL' | 'STRIPE_WEBHOOK_SECRET'>;
  enqueueWebhook: (job: BillingWebhookTask) => Promise<void>;
}

/**
 * Fixed line-item description for bank-transfer credit top-ups (Italian "causale"). This is the
 * closest thing Stripe Checkout lets us control for a manual bank transfer: it is shown to the
 * customer on the Checkout page and on the receipt/invoice, but — unlike a real bonifico —
 * the payer's own bank does not enforce it as the wire's free-text reason.
 */
export const BANK_TRANSFER_DESCRIPTION = 'Consulenza cartografica + rimborso token';

/** Checkout Session metadata.kind — lets the webhook processor tell a credit top-up apart from a
 * tier-upgrade subscription checkout (both fire checkout.session.completed / async events). */
export const BANK_TRANSFER_TOPUP_KIND = 'credit_topup_bank_transfer';

/** Card top-up: pays synchronously, so credits are granted on checkout.session.completed. The exact
 * credit amount rides in metadata.credits (server-computed at the €0.001/credit peg). */
export const CARD_TOPUP_KIND = 'credit_topup_card';

const CHECKOUT_FAILED_MESSAGE = 'Impossibile avviare il pagamento. Riprova tra poco.';

function isStripeError(error: unknown): error is Stripe.errors.StripeError {
  return error instanceof Stripe.errors.StripeError;
}

function isStripeResourceMissing(error: unknown): boolean {
  return isStripeError(error) && error.code === 'resource_missing';
}

/** Maps Stripe API failures to a stable client-facing checkout error (details stay server-side). */
function rethrowStripeCheckoutError(error: unknown): never {
  if (isStripeError(error)) {
    throw badRequest(CHECKOUT_FAILED_MESSAGE, 'checkout_failed');
  }
  throw error;
}

async function withStripeCheckout<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    rethrowStripeCheckoutError(error);
  }
}

const toPlanSummary = (plan: Plan) => ({
  tier: plan.tier,
  name: plan.name,
  priceCents: plan.priceCents,
  monthlyCredits: plan.monthlyCredits,
});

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

  async function createAndPersistCustomer(accountId: string): Promise<string> {
    const customer = await withStripeCheckout(() =>
      requireStripe().customers.create({ metadata: { accountId } }),
    );
    const existing = await repo.findSubscriptionByAccount(accountId);
    if (existing) {
      await repo.updateCustomerId(accountId, customer.id);
    } else {
      await repo.upsertCustomer(accountId, customer.id);
    }
    return customer.id;
  }

  async function ensureCustomer(accountId: string): Promise<string> {
    const existing = await repo.findSubscriptionByAccount(accountId);
    if (existing?.stripeCustomerId) {
      try {
        await requireStripe().customers.retrieve(existing.stripeCustomerId);
        return existing.stripeCustomerId;
      } catch (error) {
        if (isStripeResourceMissing(error)) {
          return createAndPersistCustomer(accountId);
        }
        rethrowStripeCheckoutError(error);
      }
    }
    return createAndPersistCustomer(accountId);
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
      const session = await withStripeCheckout(() =>
        stripeClient.checkout.sessions.create({
          mode: 'subscription',
          customer,
          line_items: [{ price: plan.stripePriceId!, quantity: 1 }],
          success_url: config.BILLING_SUCCESS_URL,
          cancel_url: config.BILLING_CANCEL_URL,
          metadata: { accountId: account.id, tier },
        }),
      );
      if (!session.url) {
        throw badRequest('Stripe did not return a checkout URL', 'checkout_failed');
      }
      return { url: session.url };
    },

    /**
     * One-off credit top-up paid by SEPA bank transfer (bonifico). Unlike `createCheckout`, this is
     * always `mode: 'payment'` — Stripe does not support bank transfers on recurring subscriptions —
     * and it never changes `Account.tier`: it only tops up the account's credit balance by the
     * chosen plan's `monthlyCredits`, using the plan catalog purely as a price/credits list.
     */
    async createBankTransferCheckout(userId: string, tier: Tier): Promise<{ url: string }> {
      const stripeClient = requireStripe();
      const account = await resolveAccount(userId);
      const plan = await repo.findPlanByTier(tier);
      if (!plan || plan.priceCents <= 0) {
        throw badRequest(`Tier ${tier} is not purchasable`, 'plan_not_purchasable');
      }
      const customer = await ensureCustomer(account.id);
      const session = await withStripeCheckout(() =>
        stripeClient.checkout.sessions.create({
          mode: 'payment',
          customer,
          payment_method_types: ['customer_balance'],
          payment_method_options: {
            customer_balance: {
              funding_type: 'bank_transfer',
              // `eu_bank_transfer.country` only accepts DE, FR, IE, or NL — it picks which country's
              // virtual IBAN Stripe issues for the customer to wire to, not the customer's own
              // country. IT is not a valid value (confirmed against the live Stripe API). SEPA credit
              // transfers are EU-wide and free/near-instant regardless of the receiving country, so an
              // Italian payer wiring to a German virtual IBAN works exactly like a domestic transfer.
              bank_transfer: { type: 'eu_bank_transfer', eu_bank_transfer: { country: 'DE' } },
            },
          },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'eur',
                unit_amount: plan.priceCents,
                product_data: { name: `${plan.name} — pacchetto crediti`, description: BANK_TRANSFER_DESCRIPTION },
              },
            },
          ],
          payment_intent_data: { description: BANK_TRANSFER_DESCRIPTION },
          success_url: config.BILLING_SUCCESS_URL,
          cancel_url: config.BILLING_CANCEL_URL,
          metadata: { accountId: account.id, tier, kind: BANK_TRANSFER_TOPUP_KIND },
        }),
      );
      if (!session.url) {
        throw badRequest('Stripe did not return a checkout URL', 'checkout_failed');
      }
      return { url: session.url };
    },

    /**
     * One-off credit top-up paid by card — the default purchase path. Covers both the fixed packs
     * (route passes the plan's priceCents) and the custom slider (arbitrary amount ≥ €20). Always
     * `mode: 'payment'`; the credit amount is computed here at the €0.001/credit peg and carried in
     * metadata so the webhook grants exactly what was charged. The first purchase unlocks Standard/Pro.
     */
    async createCardTopupCheckout(userId: string, amountCents: number): Promise<{ url: string }> {
      const stripeClient = requireStripe();
      if (!Number.isInteger(amountCents) || amountCents < MIN_TOPUP_EUR_CENTS) {
        throw badRequest(`Minimum top-up is €${MIN_TOPUP_EUR_CENTS / 100}`, 'topup_below_minimum');
      }
      const account = await resolveAccount(userId);
      const customer = await ensureCustomer(account.id);
      const credits = creditsForCents(amountCents);
      const session = await withStripeCheckout(() =>
        stripeClient.checkout.sessions.create({
          mode: 'payment',
          customer,
          payment_method_types: ['card'],
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'eur',
                unit_amount: amountCents,
                product_data: { name: `Strata — ${credits} crediti` },
              },
            },
          ],
          payment_intent_data: { description: `Ricarica ${credits} crediti Strata` },
          success_url: config.BILLING_SUCCESS_URL,
          cancel_url: config.BILLING_CANCEL_URL,
          metadata: { accountId: account.id, kind: CARD_TOPUP_KIND, credits: String(credits) },
        }),
      );
      if (!session.url) {
        throw badRequest('Stripe did not return a checkout URL', 'checkout_failed');
      }
      return { url: session.url };
    },

    /** Public catalog of purchasable plans (price + credits) — reused as the credit-pack list. */
    async listPlans(): Promise<{ plans: ReturnType<typeof toPlanSummary>[] }> {
      const plans = await repo.listPurchasablePlans();
      return { plans: plans.map(toPlanSummary) };
    },

    async createPortal(userId: string): Promise<{ url: string }> {
      const stripeClient = requireStripe();
      const account = await resolveAccount(userId);
      const customer = await ensureCustomer(account.id);
      const session = await withStripeCheckout(() =>
        stripeClient.billingPortal.sessions.create({
          customer,
          return_url: config.BILLING_SUCCESS_URL,
        }),
      );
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
      try {
        await enqueueWebhook({ eventId: event.id, type: event.type, object: event.data.object });
      } catch (error) {
        console.error(
          JSON.stringify({
            msg: 'billing webhook enqueue failed',
            eventId: event.id,
            eventType: event.type,
            err: error instanceof Error ? error.message : String(error),
          }),
        );
        // Return 503 so Stripe retries; a bare 500 from an unhandled enqueue error loses the event.
        throw serviceUnavailable('Unable to queue webhook for processing', 'task_enqueue_failed');
      }
      return { received: true };
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
