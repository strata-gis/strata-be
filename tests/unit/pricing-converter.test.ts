import { describe, expect, it } from 'vitest';
import { creditsPer1k, DEFAULT_PRICING_CONSTANTS } from '../../src/modules/pricing/pricing-converter.js';

describe('pricing-converter', () => {
  it('converts an upstream USD/1M price into whole credits per 1000 tokens', () => {
    // (3 / 1000) * 1.5 / 0.00109 = 4.13 → 4
    expect(creditsPer1k(3, DEFAULT_PRICING_CONSTANTS)).toBe(4);
    // (15 / 1000) * 1.5 / 0.00109 = 20.6 → 21
    expect(creditsPer1k(15, DEFAULT_PRICING_CONSTANTS)).toBe(21);
  });

  it('never rounds a priced model down to free', () => {
    expect(creditsPer1k(0.0001, DEFAULT_PRICING_CONSTANTS)).toBeGreaterThanOrEqual(1);
  });

  it('treats a non-positive upstream price as free', () => {
    expect(creditsPer1k(0, DEFAULT_PRICING_CONSTANTS)).toBe(0);
    expect(creditsPer1k(-1, DEFAULT_PRICING_CONSTANTS)).toBe(0);
  });

  it('scales with custom markup/reference constants', () => {
    const doubleMarkup = { markupMultiplier: DEFAULT_PRICING_CONSTANTS.markupMultiplier * 2, creditReferenceUsd: DEFAULT_PRICING_CONSTANTS.creditReferenceUsd };
    expect(creditsPer1k(3, doubleMarkup)).toBe(creditsPer1k(3, DEFAULT_PRICING_CONSTANTS) * 2);
  });
});
