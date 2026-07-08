import type { CreditsRepository } from './credits.repository.js';
import type { CreditsService } from './credits.service.js';

/**
 * Tiers that receive their monthly credit grant from this job rather than from Stripe.
 * PRO and ULTRA are paying tiers billed through Stripe subscriptions — their grant comes from the
 * `invoice.paid` webhook (billing.webhook.ts) exactly once per invoice. Including them here too
 * would double-grant every paying account once per period; only FREE (which has no invoice) uses
 * this job.
 *
 * Manual PRO/ULTRA accounts (test, comp, trial) without a Stripe subscription receive no automatic
 * grant from either path — see docs/pricing/README.md § "Known limitations".
 */
export const GRANT_TIERS = ['FREE'] as const;

/** UTC year-month, e.g. "2026-06" — the idempotency key for a period's grant. */
export function currentPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/**
 * Builds the credits-grant processor. For each account in `GRANT_TIERS` it credits the tier's
 * monthly grant exactly once per period: the ledger grant is idempotent on
 * (refType='monthly_grant', refId=period), and a MonthlyGrant row is recorded for audit. Re-running
 * the job (daily schedule) is harmless.
 */
export function createCreditsGrantRunner(deps: { repo: CreditsRepository; creditsService: CreditsService }) {
  const { repo, creditsService } = deps;

  return async function runCreditsGrant(now: Date = new Date()): Promise<{ period: string; granted: number }> {
    const period = currentPeriod(now);
    const plans = await repo.listPlans();
    const creditsByTier = new Map(plans.map((p) => [p.tier, p.monthlyCredits]));
    const accounts = await repo.listAccountsForGrant([...GRANT_TIERS]);

    let granted = 0;
    for (const account of accounts) {
      const amount = creditsByTier.get(account.tier) ?? 0;
      if (amount <= 0) {
        continue;
      }
      const didGrant = await creditsService.grant({
        accountId: account.id,
        amount,
        reason: 'monthly_grant',
        refType: 'monthly_grant',
        refId: period,
      });
      if (didGrant) {
        await repo.recordMonthlyGrant(account.id, period, amount);
        granted += 1;
      }
    }
    return { period, granted };
  };
}

export type CreditsGrantRunner = ReturnType<typeof createCreditsGrantRunner>;
