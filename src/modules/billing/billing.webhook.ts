import type { SubscriptionStatus, Tier } from '../../generated/prisma/index.js';
import type { BillingWebhookTask } from '../../core/tasks.js';
import { creditsForCents } from '../credits/credit-economics.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { BillingRepository } from './billing.repository.js';
import { BANK_TRANSFER_TOPUP_KIND, CARD_TOPUP_KIND } from './billing.service.js';

/** Map a Stripe subscription status string to our enum (default INCOMPLETE). */
function mapStatus(status: string): SubscriptionStatus {
  switch (status) {
    case 'active':
      return 'ACTIVE';
    case 'past_due':
      return 'PAST_DUE';
    case 'canceled':
      return 'CANCELED';
    case 'trialing':
      return 'TRIALING';
    default:
      return 'INCOMPLETE';
  }
}

type CheckoutSession = {
  id?: string;
  customer?: string;
  subscription?: string;
  metadata?: { accountId?: string; tier?: string; kind?: string; credits?: string };
};
type StripeSubscription = { customer?: string; status?: string; current_period_end?: number };
type Invoice = { id?: string; customer?: string };

/**
 * Cloud Task Stripe event processor (tasks are at-least-once, so every effect is idempotent):
 * - checkout.session.completed → raise Account.tier + activate the Subscription (subscription checkout only)
 * - checkout.session.async_payment_succeeded → grant the credit pack for a bank-transfer top-up once funds land
 * - checkout.session.async_payment_failed → no-op (log only); nothing was ever granted
 * - customer.subscription.updated/deleted → sync status + period end
 * - invoice.paid → grant the tier's monthly credits (idempotent on refType+refId=invoice.id)
 */
export function createBillingEventProcessor(deps: {
  repo: BillingRepository;
  creditsService: Pick<CreditsService, 'grant'>;
}) {
  const { repo, creditsService } = deps;

  /** Grant a one-off top-up's credits and unlock Standard/Pro on the first purchase (FREE → PRO,
   * never a downgrade). Idempotent: grant dedupes on refId, the tier bump only fires while FREE. */
  async function grantTopupAndUnlock(accountId: string, credits: number, refId: string, reason: string): Promise<void> {
    if (credits <= 0) {
      return;
    }
    await creditsService.grant({ accountId, amount: credits, reason, refType: 'stripe_checkout_session', refId });
    const account = await repo.findAccountById(accountId);
    if (account?.tier === 'FREE') {
      await repo.setAccountTier(accountId, 'PRO');
    }
  }

  async function grantBankTransferTopup(session: CheckoutSession): Promise<void> {
    const accountId = session.metadata?.accountId;
    const tier = session.metadata?.tier as Tier | undefined;
    if (!accountId || !tier || !session.id) {
      return;
    }
    const plan = await repo.findPlanByTier(tier);
    if (!plan) {
      return;
    }
    await grantTopupAndUnlock(accountId, creditsForCents(plan.priceCents), session.id, 'stripe_bank_transfer');
  }

  return async function processBillingEvent(job: BillingWebhookTask): Promise<void> {
    switch (job.type) {
      case 'checkout.session.completed': {
        const session = job.object as CheckoutSession;
        // Card top-ups pay synchronously — the payment is already settled here, so grant + unlock now.
        if (session.metadata?.kind === CARD_TOPUP_KIND) {
          const accountId = session.metadata?.accountId;
          const credits = Number(session.metadata?.credits);
          if (accountId && session.id && Number.isFinite(credits)) {
            await grantTopupAndUnlock(accountId, credits, session.id, 'stripe_card_topup');
          }
          return;
        }
        // Bank-transfer top-ups only complete the *checkout*, not the payment — the payer's bank
        // still needs days to move the funds. Nothing to grant/upgrade yet; wait for the async event.
        if (session.metadata?.kind === BANK_TRANSFER_TOPUP_KIND) {
          return;
        }
        const accountId = session.metadata?.accountId;
        const tier = session.metadata?.tier as Tier | undefined;
        if (!accountId || !tier) {
          return;
        }
        await repo.updateSubscription(accountId, {
          stripeSubscriptionId: session.subscription ?? null,
          status: 'ACTIVE',
          tier,
        });
        await repo.setAccountTier(accountId, tier);
        return;
      }

      case 'checkout.session.async_payment_succeeded': {
        const session = job.object as CheckoutSession;
        if (session.metadata?.kind === BANK_TRANSFER_TOPUP_KIND) {
          await grantBankTransferTopup(session);
        }
        return;
      }

      case 'checkout.session.async_payment_failed':
        return; // funds never arrived — nothing was granted, nothing to undo

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = job.object as StripeSubscription;
        if (!sub.customer) {
          return;
        }
        const record = await repo.findSubscriptionByCustomer(sub.customer);
        if (!record) {
          return;
        }
        const status = job.type === 'customer.subscription.deleted' ? 'CANCELED' : mapStatus(sub.status ?? 'incomplete');
        await repo.updateSubscription(record.accountId, {
          status,
          ...(status === 'CANCELED' ? { tier: 'FREE' } : {}),
          currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
        });
        if (status === 'CANCELED') {
          await repo.setAccountTier(record.accountId, 'FREE');
        }
        return;
      }

      case 'invoice.paid': {
        const invoice = job.object as Invoice;
        if (!invoice.customer || !invoice.id) {
          return;
        }
        const record = await repo.findSubscriptionByCustomer(invoice.customer);
        if (!record) {
          return;
        }
        const plan = await repo.findPlanByTier(record.tier);
        if (!plan || plan.monthlyCredits <= 0) {
          return;
        }
        await creditsService.grant({
          accountId: record.accountId,
          amount: plan.monthlyCredits,
          reason: 'stripe_invoice',
          refType: 'stripe_invoice',
          refId: invoice.id,
        });
        return;
      }

      default:
        return;
    }
  };
}

export type BillingEventProcessor = ReturnType<typeof createBillingEventProcessor>;
