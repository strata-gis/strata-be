import { describe, expect, it } from 'vitest';
import { allocateSelectionBudget } from '../../src/modules/discovery/discovery.selection-budget.js';
const mib = 1_048_576;
describe('authorized selection budget', () => {
  it('fits differently sized files within one cap without arbitrary equal-split failures', () => {
    const limits = allocateSelectionBudget([{ mode: 'file', estimatedBytes: mib }, { mode: 'file', estimatedBytes: 80 * mib }], 90, 1);
    expect(limits[1]!.maxBytes).toBeGreaterThanOrEqual(80 * mib);
    expect(limits.reduce((sum, limit) => sum + limit.maxCredits, 0)).toBeLessThanOrEqual(90);
  });
  it('reserves no acquisition credits for services and caps unknown files', () => {
    expect(allocateSelectionBudget([{ mode: 'service' }, { mode: 'file' }], 20, 2)).toEqual([
      { maxBytes: 0, maxCredits: 0 }, { maxBytes: 10 * mib, maxCredits: 20 },
    ]);
    expect(() => allocateSelectionBudget([{ mode: 'file', estimatedBytes: 21 * mib }], 20, 1)).toThrow(/Budget/);
    expect(() => allocateSelectionBudget([{ mode: 'file', estimatedBytes: 2 * mib, maxBytes: mib }], 20, 1)).toThrow(/byte limit/);
  });
});
