import type { ModelsRepository } from './models.repository.js';

export function createModelsService(deps: { repo: ModelsRepository }) {
  const { repo } = deps;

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
  };
}

export type ModelsService = ReturnType<typeof createModelsService>;
