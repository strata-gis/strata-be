import { notFound } from '../../core/errors.js';
import type { ModelsRepository } from './models.repository.js';

export function createModelsService(deps: { repo: ModelsRepository }) {
  const { repo } = deps;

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
      return {
        items: models.map((model) => ({
          id: model.modelId,
          label: model.label,
          provider: model.provider,
          contextWindow: model.contextWindow,
          priceInCredits: { input: model.creditsPerInput, output: model.creditsPerOutput },
          capabilities: model.capabilities.length > 0
            ? model.capabilities
            : model.modelId.includes('embedding') ? ['embeddings'] : ['chat', 'streaming'],
          tierAvailability: plans
            .filter((plan) => plan.allowedModels.includes(model.modelId))
            .map((plan) => plan.tier),
        })),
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
