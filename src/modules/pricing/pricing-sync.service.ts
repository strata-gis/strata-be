import { CURATED_MODELS } from './curated-models.js';
import type { OpenRouterModelInfo } from './openrouter-catalog.client.js';
import { creditsPer1k } from './pricing-converter.js';
import type { PricingRepository } from './pricing.repository.js';

export interface PricingSyncError {
  modelId: string;
  message: string;
}

export interface PricingSyncResult {
  modelsUpdated: number;
  modelsSkipped: number;
  errors: PricingSyncError[];
}

/**
 * Background price converter (run by the `pricing-sync` Cloud Task). Fetches the live OpenRouter
 * catalog, matches it against the curated allowlist, and converts upstream USD pricing into credits
 * via the markup formula documented in docs/pricing/README.md — then upserts `ModelPrice` so
 * `quoteCredits` reads fresh numbers without touching the request hot path. `kind: 'manual'` entries
 * (the `managed-plan` alias, `openrouter/auto`, and the Strata embedding model) have no single fixed
 * upstream price and are skipped; they keep whatever credits the seed/admin catalog set.
 */
export function createPricingSyncService(deps: {
  repo: PricingRepository;
  fetchCatalog: () => Promise<OpenRouterModelInfo[]>;
}) {
  const { repo, fetchCatalog } = deps;

  return {
    async run(): Promise<PricingSyncResult> {
      const syncRun = await repo.startSyncRun();
      const errors: PricingSyncError[] = [];
      let modelsUpdated = 0;
      let modelsSkipped = 0;

      try {
        const [catalog, constants] = await Promise.all([fetchCatalog(), repo.loadConstants()]);
        const catalogById = new Map(catalog.map((model) => [model.id, model]));

        for (const curated of CURATED_MODELS) {
          if (curated.kind === 'manual') {
            modelsSkipped += 1;
            continue;
          }
          const upstream = catalogById.get(curated.modelId);
          if (!upstream) {
            errors.push({ modelId: curated.modelId, message: 'Model not found in OpenRouter catalog' });
            modelsSkipped += 1;
            continue;
          }
          await repo.upsertModelPrice({
            modelId: curated.modelId,
            label: curated.label,
            provider: 'openrouter',
            creditsPerInput: creditsPer1k(upstream.promptUsdPerMTok, constants),
            creditsPerOutput: creditsPer1k(upstream.completionUsdPerMTok, constants),
            contextWindow: upstream.contextLength,
            capabilities: curated.capabilities,
            category: curated.category,
            tierMin: curated.tierMin,
            upstreamUsdPer1mInput: upstream.promptUsdPerMTok,
            upstreamUsdPer1mOutput: upstream.completionUsdPerMTok,
          });
          modelsUpdated += 1;
        }
      } catch (error) {
        errors.push({ modelId: '*', message: (error as Error).message });
      }

      await repo.finishSyncRun(syncRun.id, { modelsUpdated, modelsSkipped, errors });
      return { modelsUpdated, modelsSkipped, errors };
    },
  };
}

export type PricingSyncService = ReturnType<typeof createPricingSyncService>;
