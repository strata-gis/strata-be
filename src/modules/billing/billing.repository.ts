import type { SubscriptionStatus, Tier } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface SubscriptionUpdate {
  stripeSubscriptionId?: string | null;
  status?: SubscriptionStatus;
  tier?: Tier;
  currentPeriodEnd?: Date | null;
}

/** Billing data access. Prisma queries only — Stripe API calls live in the service. */
export function createBillingRepository(prisma: Database) {
  return {
    findAccountByUserId(userId: string) {
      return prisma.account.findUnique({ where: { userId }, select: { id: true, tier: true } });
    },

    findAccountById(accountId: string) {
      return prisma.account.findUnique({ where: { id: accountId }, select: { id: true, tier: true } });
    },

    findSubscriptionByAccount(accountId: string) {
      return prisma.subscription.findUnique({ where: { accountId } });
    },

    findSubscriptionByCustomer(stripeCustomerId: string) {
      return prisma.subscription.findUnique({ where: { stripeCustomerId } });
    },

    /** Persists the Stripe customer id on first checkout/portal use. */
    upsertCustomer(accountId: string, stripeCustomerId: string) {
      return prisma.subscription.upsert({
        where: { accountId },
        create: { accountId, stripeCustomerId },
        update: {},
      });
    },

    /** Replaces a stale Stripe customer id (e.g. after switching Stripe accounts/keys). */
    updateCustomerId(accountId: string, stripeCustomerId: string) {
      return prisma.subscription.update({ where: { accountId }, data: { stripeCustomerId } });
    },

    updateSubscription(accountId: string, data: SubscriptionUpdate) {
      return prisma.subscription.update({ where: { accountId }, data });
    },

    setAccountTier(accountId: string, tier: Tier) {
      return prisma.account.update({ where: { id: accountId }, data: { tier } });
    },

    findPlanByTier(tier: Tier) {
      return prisma.plan.findUnique({ where: { tier } });
    },

    /** Plans with a positive price are the ones a customer can actually purchase. */
    listPurchasablePlans() {
      return prisma.plan.findMany({ where: { priceCents: { gt: 0 } }, orderBy: { priceCents: 'asc' } });
    },

    /** Idempotency guard — throws P2002 when the event id was already accepted. */
    recordWebhookEvent(eventId: string, type: string) {
      return prisma.processedWebhookEvent.create({ data: { eventId, type } });
    },
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
