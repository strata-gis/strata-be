import type { Database } from '../../core/prisma.js';

export function createModelsRepository(prisma: Database) {
  return {
    listActiveModels() {
      return prisma.modelPrice.findMany({ where: { active: true }, orderBy: { modelId: 'asc' } });
    },

    listPlans() {
      return prisma.plan.findMany({ orderBy: { priceCents: 'asc' } });
    },

    findAccountIdByUserId(userId: string) {
      return prisma.account.findUnique({ where: { userId }, select: { id: true } });
    },

    findPreferences(accountId: string) {
      return prisma.accountModelPreference.findMany({ where: { accountId } });
    },

    upsertPreference(accountId: string, modelId: string, enabled: boolean) {
      return prisma.accountModelPreference.upsert({
        where: { accountId_modelId: { accountId, modelId } },
        create: { accountId, modelId, enabled },
        update: { enabled },
      });
    },
  };
}

export type ModelsRepository = ReturnType<typeof createModelsRepository>;
