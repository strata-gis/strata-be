/**
 * Prepaid credit-pack economics. The peg 1000 credits = €1 (€0.001/credit) is load-bearing: it ties
 * every pack's euro price to the pricing reference (`credit_reference_usd`), so the markup formula
 * keeps a positive margin even when a user spends a pack down to zero on the priciest model. Change
 * these together with the pricing constants in `../pricing/pricing-converter.ts` and the spec at
 * docs/pricing/pricing-crediti-pacchetti.
 */
export const CREDITS_PER_EUR_CENT = 10; // €0.01 → 10 credits, so €1 → 1000 credits

/** One-off free grant at signup (~€1 of value). Replaces the recurring monthly FREE quota. */
export const SIGNUP_STARTER_CREDITS = 1000;

/** Floor for the custom "choose your amount" top-up (slider). €20. */
export const MIN_TOPUP_EUR_CENTS = 2000;

/** Euro cents → credits at the fixed peg. Floors partial cents so we never over-grant. */
export function creditsForCents(cents: number): number {
  return Math.floor(cents) * CREDITS_PER_EUR_CENT;
}

/** Low-balance warning fires once the balance drops to this fraction of the last grant (80% used). */
export const LOW_BALANCE_WARN_FRACTION = 0.2;

export type BalanceStatus = 'ok' | 'low' | 'depleted';

/**
 * Derive the client-facing balance status + the warning threshold. `lastGrant` is the size of the
 * most recent top-up/starter; warning at 20% left ≈ "80% consumed". With no grant on record there is
 * nothing to warn against, so only true depletion (available ≤ 0) is flagged.
 */
export function balanceStatus(
  available: number,
  lastGrant: number | null,
): { status: BalanceStatus; warnThreshold: number } {
  const warnThreshold = lastGrant && lastGrant > 0 ? Math.ceil(lastGrant * LOW_BALANCE_WARN_FRACTION) : 0;
  if (available <= 0) return { status: 'depleted', warnThreshold };
  if (warnThreshold > 0 && available <= warnThreshold) return { status: 'low', warnThreshold };
  return { status: 'ok', warnThreshold };
}
