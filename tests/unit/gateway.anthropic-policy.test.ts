import { describe, expect, it } from 'vitest';
import { planAnthropicFallback } from '../../src/modules/gateway/gateway.anthropic-policy.js';
import { resolveManagedModelRoute } from '../../src/modules/gateway/gateway.model-routing.js';
import { FAST_MODEL, MANAGED_PLAN_MODEL } from '../../src/modules/pricing/curated-models.js';

const models = ['managed-plan', FAST_MODEL, MANAGED_PLAN_MODEL];

describe('Anthropic fallback model policy', () => {
  it.each([
    ['FREE', 1024, FAST_MODEL],
    ['PRO', 2048, MANAGED_PLAN_MODEL],
    ['ULTRA', 4096, MANAGED_PLAN_MODEL],
    ['ENTERPRISE', 4096, MANAGED_PLAN_MODEL],
  ] as const)('caps %s and only selects Standard for authorized complex work', (tier, maxTokens, complexModel) => {
    const automatic = resolveManagedModelRoute();
    expect(planAnthropicFallback(automatic, tier, models, false)).toMatchObject({ model: FAST_MODEL, maxTokens });
    expect(planAnthropicFallback(automatic, tier, models, true)).toMatchObject({ model: complexModel, maxTokens });
  });

  it('preserves explicit Standard and refuses a model outside the entitlement', () => {
    const explicit = resolveManagedModelRoute(MANAGED_PLAN_MODEL);
    expect(planAnthropicFallback(explicit, 'FREE', models, false)?.model).toBe(MANAGED_PLAN_MODEL);
    expect(planAnthropicFallback(explicit, 'FREE', [FAST_MODEL], false)).toBeUndefined();
  });
});
