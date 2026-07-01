import type { ModelsRepository } from './models.repository.js';

export function createModelsService(deps: { repo: ModelsRepository }) {
  const { repo } = deps;

  return {
    async listModels() {
      const models = await repo.listActiveModels();
      return {
        items: models.map((model) => ({
          id: model.modelId,
          label: model.label,
          provider: model.provider,
          contextWindow: model.contextWindow,
          priceInCredits: { input: model.creditsPerInput, output: model.creditsPerOutput },
          capabilities: model.modelId.includes('embedding') ? ['embeddings'] : ['chat', 'streaming'],
        })),
      };
    },
  };
}

export type ModelsService = ReturnType<typeof createModelsService>;
