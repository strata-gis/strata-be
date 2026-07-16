import { notFound } from '../../core/errors.js';
import { CURATED_MODELS } from '../pricing/curated-models.js';
import type { ModelsRepository } from './models.repository.js';

export function createModelsService(deps: { repo: ModelsRepository }) {
  const { repo } = deps;
  const curatedRank = new Map(CURATED_MODELS.map((model, index) => [model.modelId, index]));
  const curatedById = new Map(CURATED_MODELS.map((model) => [model.modelId, model]));

  async function resolveAccountId(userId: string): Promise<string> {
    const account = await repo.findAccountIdByUserId(userId);
    if (!account) {
      throw notFound('Account not found', 'account_not_found');
    }
    return account.id;
  }

  return {
    async listModels() {
      const [models, plans] = await Promise.all([repo.listActiveModels(), repo.listPlans()]);
      const orderedModels = [...models].sort((a, b) => {
        const rankA = curatedRank.get(a.modelId) ?? Number.MAX_SAFE_INTEGER;
        const rankB = curatedRank.get(b.modelId) ?? Number.MAX_SAFE_INTEGER;
        return rankA - rankB || a.modelId.localeCompare(b.modelId);
      });
      return {
        items: orderedModels.map((model) => {
          const curated = curatedById.get(model.modelId);
          return {
            id: model.modelId,
            label: model.label,
            provider: 'strata',
            contextWindow: model.contextWindow,
            priceInCredits: { input: model.creditsPerInput, output: model.creditsPerOutput },
            capabilities: model.capabilities.length > 0
              ? model.capabilities
              : model.modelId.includes('embedding') ? ['embeddings'] : ['chat', 'streaming'],
            tierAvailability: plans
              .filter((plan) => plan.allowedModels.includes(model.modelId))
              .map((plan) => plan.tier),
            ...(curated?.agentMaxTokens ? { agentMaxTokens: curated.agentMaxTokens, agentToolRounds: curated.agentToolRounds } : {}),
          };
        }),
      };
    },

    /** Merges the active catalog with saved overrides — models default to enabled. */
    async getPreferences(userId: string) {
      const accountId = await resolveAccountId(userId);
      const [models, overrides] = await Promise.all([repo.listActiveModels(), repo.findPreferences(accountId)]);
      const overrideById = new Map(overrides.map((o) => [o.modelId, o.enabled]));
      return {
        items: models.map((model) => ({
          modelId: model.modelId,
          enabled: overrideById.get(model.modelId) ?? true,
        })),
      };
    },

    async setPreference(userId: string, modelId: string, enabled: boolean): Promise<{ modelId: string; enabled: boolean }> {
      const accountId = await resolveAccountId(userId);
      const models = await repo.listActiveModels();
      if (!models.some((model) => model.modelId === modelId)) {
        throw notFound(`Unknown model ${modelId}`, 'unknown_model');
      }
      await repo.upsertPreference(accountId, modelId, enabled);
      return { modelId, enabled };
    },
  };
}

export type ModelsService = ReturnType<typeof createModelsService>;
