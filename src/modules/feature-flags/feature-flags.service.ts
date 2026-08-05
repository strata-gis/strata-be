import type { Tier } from '../../generated/prisma/index.js';
import { ALL_TOOL_IDS, normalizeAllowedTools } from '../../core/tools.js';
import type { FeatureFlagsRepository } from './feature-flags.repository.js';

export interface TierFeatures {
  tier: Tier;
  monthlyCredits: number;
  rateLimitPerMin: number;
  allowedModels: string[];
  allowedTools: string[];
}

const CLIENT_TOOL_IDS = new Set<string>(ALL_TOOL_IDS);

function normalizedClientToolCatalog(planTools: string[]): string[] {
  return normalizeAllowedTools([...planTools, ...ALL_TOOL_IDS]).filter((tool) => CLIENT_TOOL_IDS.has(tool));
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
        allowedTools: normalizedClientToolCatalog(plan.allowedTools),
      };
    },

    async isModelAllowedForTier(tier: Tier, modelId: string): Promise<boolean> {
      const plan = await requirePlan(tier);
      return plan.allowedModels.includes(modelId);
    },

    async isToolAllowedForTier(tier: Tier, toolId: string): Promise<boolean> {
      const plan = await requirePlan(tier);
      return normalizeAllowedTools(plan.allowedTools).includes(toolId);
    },
  };
}

export type FeatureFlagsService = ReturnType<typeof createFeatureFlagsService>;
