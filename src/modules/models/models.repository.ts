import type { Database } from '../../core/prisma.js';

export function createModelsRepository(prisma: Database) {
  return {
    listActiveModels() {
      return prisma.modelPrice.findMany({ where: { active: true }, orderBy: { modelId: 'asc' } });
    },

    listPlans() {
      return prisma.plan.findMany({ orderBy: { priceCents: 'asc' } });
    },
  };
}

export type ModelsRepository = ReturnType<typeof createModelsRepository>;
