import type { CreditsRepository } from './credits.repository.js';
import type { CreditsService } from './credits.service.js';

/** Tiers that receive an automatic monthly credit grant. ENTERPRISE is custom-billed; ULTRA via Stripe. */
export const GRANT_TIERS = ['FREE', 'PRO'] as const;

/** UTC year-month, e.g. "2026-06" — the idempotency key for a period's grant. */
export function currentPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/**
 * Builds the credits-grant processor. For each FREE/PRO account it credits the tier's monthly grant
 * exactly once per period: the ledger grant is idempotent on (refType='monthly_grant', refId=period),
 * and a MonthlyGrant row is recorded for audit. Re-running the job (daily schedule) is harmless.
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
