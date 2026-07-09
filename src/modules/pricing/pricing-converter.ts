export interface PricingConstants {
  markupMultiplier: number;
  creditReferenceUsd: number;
}

/**
 * Prepaid credit-pack economics (see docs/pricing/pricing-crediti-pacchetti). Users buy credits at a
 * fixed peg of 1000 credits = €1 (€0.001/credit) and can spend them down to zero, so margin must hold
 * at 100% consumption on the priciest model. With markup 1.5 the real upstream cost anchors at
 * ref/markup ≈ $0.000727 ≈ €0.00067 per credit, giving ~33% gross margin on AI cost against the
 * €0.001 sale price (FX-dependent, since OpenRouter bills USD). `creditReferenceUsd` is the USD sale
 * value of one credit (≈ €0.001 at 1 EUR = 1.09 USD).
 */
export const DEFAULT_PRICING_CONSTANTS: PricingConstants = {
  markupMultiplier: 1.5,
  creditReferenceUsd: 0.00109,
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
