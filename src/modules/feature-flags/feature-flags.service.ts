import type { Tier } from '../../generated/prisma/index.js';
import type { FeatureFlagsRepository } from './feature-flags.repository.js';

export interface TierFeatures {
  tier: Tier;
  monthlyCredits: number;
  rateLimitPerMin: number;
  allowedModels: string[];
  allowedTools: string[];
}

const MUTATING_TOOL_IDS = [
  'set_canvas_extent',
  'add_layer_from_file',
  'add_layer_from_service',
  'run_processing_algorithm',
  'edit_feature_geometry',
  'update_feature_attributes',
  'calculate_field',
  'batch_update_attributes',
  'select_features',
  'manage_project',
  'configure_snapping',
  'style_layer',
  'style_layer_advanced',
  'create_print_layout',
  'edit_print_layout',
  'export_map',
  'propose_edit',
  'propose_create_file',
  'propose_delete_file',
  'propose_multi_edit',
  'run_python',
  'install_python_package',
  'download_file',
  'reindex_workspace',
  'reindex_layers',
];

function normalizeAllowedTools(tools: string[]): string[] {
  const normalized: string[] = [];
  const add = (tool: string) => {
    if (!normalized.includes(tool)) normalized.push(tool);
  };
  const addMany = (items: string[]) => items.forEach(add);

  for (const tool of tools) {
    if (tool === 'search') {
      addMany(['search_workspace', 'web_search', 'catalog_search']);
    } else if (tool === 'code') {
      addMany(MUTATING_TOOL_IDS);
    } else if (tool === 'vision') {
      add('capture_map_canvas');
    } else {
      add(tool);
    }
  }
  if (normalized.includes('web_search')) add('catalog_search');
  return normalized;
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
