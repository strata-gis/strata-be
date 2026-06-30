import type { Tier } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

/** Feature-flags data access — reads the seeded tier catalog. Prisma queries only. */
export function createFeatureFlagsRepository(prisma: Database) {
  return {
    findPlanByTier(tier: Tier) {
      return prisma.plan.findUnique({ where: { tier } });
    },
  };
}

export type FeatureFlagsRepository = ReturnType<typeof createFeatureFlagsRepository>;
