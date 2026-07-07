import type { Prisma, Tier } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';
import { DEFAULT_PRICING_CONSTANTS, type PricingConstants } from './pricing-converter.js';

export interface ModelPriceUpsertInput {
  modelId: string;
  label: string;
  provider: string;
  creditsPerInput: number;
  creditsPerOutput: number;
  contextWindow: number;
  capabilities: string[];
  category: string;
  tierMin: Tier;
  upstreamUsdPer1mInput: number;
  upstreamUsdPer1mOutput: number;
}

export interface SyncRunResult {
  modelsUpdated: number;
  modelsSkipped: number;
  errors: unknown;
}

export function createPricingRepository(prisma: Database) {
  return {
    /** Reads markup/margin constants from `PricingConfig`, falling back to the documented defaults. */
    async loadConstants(): Promise<PricingConstants> {
      const rows = await prisma.pricingConfig.findMany();
      const byKey = new Map(rows.map((row) => [row.key, row.value]));
      const markupMultiplier = Number(byKey.get('markup_multiplier'));
      const creditReferenceUsd = Number(byKey.get('credit_reference_usd'));
      return {
        markupMultiplier:
          Number.isFinite(markupMultiplier) && markupMultiplier > 0
            ? markupMultiplier
            : DEFAULT_PRICING_CONSTANTS.markupMultiplier,
        creditReferenceUsd:
          Number.isFinite(creditReferenceUsd) && creditReferenceUsd > 0
            ? creditReferenceUsd
            : DEFAULT_PRICING_CONSTANTS.creditReferenceUsd,
      };
    },

    startSyncRun() {
      return prisma.pricingSyncRun.create({ data: {} });
    },

    finishSyncRun(id: string, result: SyncRunResult) {
      return prisma.pricingSyncRun.update({
        where: { id },
        data: {
          finishedAt: new Date(),
          modelsUpdated: result.modelsUpdated,
          modelsSkipped: result.modelsSkipped,
          errors: result.errors as Prisma.InputJsonValue,
        },
      });
    },

    /** Upserts the converted price + upstream audit fields; leaves `active` untouched on update. */
    upsertModelPrice(input: ModelPriceUpsertInput) {
      const { modelId, ...rest } = input;
      return prisma.modelPrice.upsert({
        where: { modelId },
        create: { modelId, active: true, ...rest, syncedAt: new Date() },
        update: { ...rest, syncedAt: new Date() },
      });
    },

    findModelPrice(modelId: string) {
      return prisma.modelPrice.findUnique({ where: { modelId } });
    },

    listToolPrices() {
      return prisma.toolPrice.findMany({ orderBy: { toolName: 'asc' } });
    },

    /** Returns only active rows; callers fall back to hardcoded defaults when null — `active: false` does not disable the tool. */
    findToolPrice(toolName: string) {
      return prisma.toolPrice.findFirst({ where: { toolName, active: true } });
    },

    upsertToolPrice(toolName: string, credits: number) {
      return prisma.toolPrice.upsert({
        where: { toolName },
        create: { toolName, credits },
        update: { credits },
      });
    },
  };
}

export type PricingRepository = ReturnType<typeof createPricingRepository>;
