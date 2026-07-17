import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { allowedModelsForTier } from '../../src/modules/pricing/curated-models.js';

describe('pricing catalog documentation', () => {
  it('keeps tier model lists aligned with the seeded curated catalog', async () => {
    const csv = await readFile(new URL('../../docs/pricing/strata-pricing-catalog.csv', import.meta.url), 'utf8');
    for (const [tier, key] of [['FREE', 'free'], ['PRO', 'pro'], ['ULTRA', 'ultra'], ['ENTERPRISE', 'enterprise']] as const) {
      const line = csv.split('\n').find((row) => row.startsWith(`plan,${key},`));
      expect(line).toContain(`"${allowedModelsForTier(tier).join(',')}"`);
    }
  });
});
