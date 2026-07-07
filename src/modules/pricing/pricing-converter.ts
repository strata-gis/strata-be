export interface PricingConstants {
  markupMultiplier: number;
  creditReferenceUsd: number;
}

/**
 * Defaults mirror the `meta` rows in docs/pricing/strata-pricing-catalog.csv (58% target gross
 * margin). `creditReferenceUsd` is calibrated so `anthropic/claude-sonnet-4.6` ($3/$15 per 1M
 * input/output) lands on 4/20 credits per 1k tokens — the balanced-tier reference point the rest of
 * the curated catalog is priced relative to.
 */
export const DEFAULT_PRICING_CONSTANTS: PricingConstants = {
  markupMultiplier: 2.38,
  creditReferenceUsd: 0.001785,
};

/**
 * Converts an upstream USD-per-1M-token price into credits per 1000 tokens, per the formula
 * documented in docs/pricing/README.md:
 *
 *   raw_credits_per_1k = (upstream_usd_per_1m / 1000) * markup_multiplier / credit_reference_usd
 *
 * Rounded to the nearest whole credit; a model with a nonzero upstream cost is never rounded down
 * to free.
 */
export function creditsPer1k(usdPer1m: number, constants: PricingConstants = DEFAULT_PRICING_CONSTANTS): number {
  if (usdPer1m <= 0) return 0;
  const raw = ((usdPer1m / 1000) * constants.markupMultiplier) / constants.creditReferenceUsd;
  return Math.max(1, Math.round(raw));
}
