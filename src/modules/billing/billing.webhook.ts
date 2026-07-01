import type { SubscriptionStatus, Tier } from '../../generated/prisma/index.js';
import type { BillingWebhookTask } from '../../core/tasks.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { BillingRepository } from './billing.repository.js';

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

type CheckoutSession = { customer?: string; subscription?: string; metadata?: { accountId?: string; tier?: string } };
type StripeSubscription = { customer?: string; status?: string; current_period_end?: number };
type Invoice = { id?: string; customer?: string };

/**
 * Cloud Task Stripe event processor (tasks are at-least-once, so every effect is idempotent):
 * - checkout.session.completed → raise Account.tier + activate the Subscription
 * - customer.subscription.updated/deleted → sync status + period end
 * - invoice.paid → grant the tier's monthly credits (idempotent on refType+refId=invoice.id)
 */
export function createBillingEventProcessor(deps: {
  repo: BillingRepository;
  creditsService: Pick<CreditsService, 'grant'>;
}) {
  const { repo, creditsService } = deps;

  return async function processBillingEvent(job: BillingWebhookTask): Promise<void> {
    switch (job.type) {
      case 'checkout.session.completed': {
        const session = job.object as CheckoutSession;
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
