import { describe, expect, it } from 'vitest';
import { createPricingSyncService } from '../../src/modules/pricing/pricing-sync.service.js';
import { DEFAULT_PRICING_CONSTANTS } from '../../src/modules/pricing/pricing-converter.js';
import { CURATED_MODELS } from '../../src/modules/pricing/curated-models.js';
import type { OpenRouterModelInfo } from '../../src/modules/pricing/openrouter-catalog.client.js';

/** In-memory model of PricingRepository — mirrors the ModelPrice upsert + sync-run audit trail. */
function makeRepo() {
  const modelPrices = new Map<string, unknown>();
  const runs: Array<{ id: string; finished?: unknown }> = [];
  let seq = 0;

  const repo = {
    async loadConstants() {
      return DEFAULT_PRICING_CONSTANTS;
    },
    async startSyncRun() {
      const run = { id: `run_${++seq}` };
      runs.push(run);
      return run;
    },
    async finishSyncRun(id: string, result: unknown) {
      const run = runs.find((r) => r.id === id);
      if (run) run.finished = result;
    },
    async upsertModelPrice(input: { modelId: string }) {
      modelPrices.set(input.modelId, input);
      return input;
    },
  };

  return { repo, modelPrices, runs };
}

const openRouterModelsFor = (curatedIds: string[]): OpenRouterModelInfo[] =>
  curatedIds.map((id) => ({
    id,
    name: id,
    contextLength: 128_000,
    promptUsdPerMTok: 3,
    completionUsdPerMTok: 15,
    supportsTools: true,
  }));

describe('pricing-sync.service', () => {
  it('upserts credits for every OpenRouter-priced curated model and skips manual entries', async () => {
    const { repo, modelPrices, runs } = makeRepo();
    const openRouterModels = CURATED_MODELS.filter((m) => m.kind === 'openrouter').map((m) => m.modelId);
    const service = createPricingSyncService({ repo, fetchCatalog: async () => openRouterModelsFor(openRouterModels) });

    const result = await service.run();

    const manualCount = CURATED_MODELS.filter((m) => m.kind === 'manual').length;
    expect(result.modelsUpdated).toBe(openRouterModels.length);
    expect(result.modelsSkipped).toBe(manualCount);
    expect(result.errors).toEqual([]);
    expect(modelPrices.get('anthropic/claude-sonnet-4.6')).toMatchObject({
      creditsPerInput: 4,
      creditsPerOutput: 21,
      upstreamUsdPer1mInput: 3,
      upstreamUsdPer1mOutput: 15,
    });
    expect(modelPrices.has('managed-plan')).toBe(false);
    expect(runs[0]?.finished).toMatchObject({ modelsUpdated: openRouterModels.length, modelsSkipped: manualCount });
  });

  it('records a per-model error and keeps going when a curated model is missing from the OpenRouter catalog', async () => {
    const { repo, modelPrices } = makeRepo();
    const service = createPricingSyncService({ repo, fetchCatalog: async () => [] });

    const result = await service.run();

    expect(modelPrices.size).toBe(0);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0]).toMatchObject({ message: 'Model not found in OpenRouter catalog' });
  });

  it('records a top-level error when the catalog fetch itself fails', async () => {
    const { repo } = makeRepo();
    const service = createPricingSyncService({
      repo,
      fetchCatalog: async () => {
        throw new Error('network down');
      },
    });

    const result = await service.run();

    expect(result.modelsUpdated).toBe(0);
    expect(result.errors).toEqual([{ modelId: '*', message: 'network down' }]);
  });
});
