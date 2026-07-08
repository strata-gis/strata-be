import type { Tier } from '../../generated/prisma/index.js';
import { normalizeAllowedTools } from '../../core/tools.js';
import type { FeatureFlagsRepository } from './feature-flags.repository.js';

export interface TierFeatures {
  tier: Tier;
  monthlyCredits: number;
  rateLimitPerMin: number;
  allowedModels: string[];
  allowedTools: string[];
}

/**
 * Tier → capability mapping, read from the seeded `Plan` catalog. Exposes the client-facing feature
 * map (`getFeatures`) and the server-authoritative gate (`isModelAllowedForTier`) the gateway (B2)
 * uses in its pre-flight check.
 */
export function createFeatureFlagsService(deps: { repo: FeatureFlagsRepository }) {
  const { repo } = deps;

  async function requirePlan(tier: Tier) {
    const plan = await repo.findPlanByTier(tier);
    if (!plan) {
      // Seed must have run; a missing plan is a server misconfiguration, not a client error.
      throw new Error(`Plan not configured for tier ${tier}`);
    }
    return plan;
  }

  return {
    async getFeatures(tier: Tier): Promise<TierFeatures> {
      const plan = await requirePlan(tier);
      return {
        tier,
        monthlyCredits: plan.monthlyCredits,
        rateLimitPerMin: plan.rateLimitPerMin,
        allowedModels: plan.allowedModels,
        allowedTools: normalizeAllowedTools(plan.allowedTools),
      };
    },

    async isModelAllowedForTier(tier: Tier, modelId: string): Promise<boolean> {
      const plan = await requirePlan(tier);
      return plan.allowedModels.includes(modelId);
    },
  };
}

export type FeatureFlagsService = ReturnType<typeof createFeatureFlagsService>;
