import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createModelsService } from '../../src/modules/models/models.service.js';
import type { ModelsRepository } from '../../src/modules/models/models.repository.js';

const CATALOG = [
  {
    modelId: 'openai/gpt-4o-mini',
    label: 'GPT-4o mini',
    provider: 'openrouter',
    creditsPerInput: 1,
    creditsPerOutput: 2,
    contextWindow: 128_000,
    capabilities: ['chat', 'streaming'],
    active: true,
  },
  {
    modelId: 'managed-plan',
    label: 'Strata Managed',
    provider: 'openrouter',
    creditsPerInput: 3,
    creditsPerOutput: 15,
    contextWindow: 200_000,
    capabilities: ['chat', 'streaming'],
    active: true,
  },
];

function makeFakeRepo(opts: { userId?: string; overrides?: Array<{ modelId: string; enabled: boolean }> } = {}) {
  const { userId = 'user_1', overrides = [] } = opts;
  const stored = new Map(overrides.map((o) => [o.modelId, o.enabled]));

  const repo = {
    async listActiveModels() {
      return CATALOG as never;
    },
    async listPlans() {
      return [
        { tier: 'FREE', priceCents: 0, allowedModels: ['managed-plan', 'openai/gpt-4o-mini'] },
        { tier: 'PRO', priceCents: 2000, allowedModels: ['managed-plan', 'openai/gpt-4o-mini'] },
      ] as never;
    },
    async findAccountIdByUserId(uid: string) {
      return uid === userId ? { id: 'acc_1' } : null;
    },
    async findPreferences() {
      return Array.from(stored.entries()).map(([modelId, enabled]) => ({ modelId, enabled })) as never;
    },
    async upsertPreference(_accountId: string, modelId: string, enabled: boolean) {
      stored.set(modelId, enabled);
      return { modelId, enabled } as never;
    },
  };
  return { repo: repo as unknown as ModelsRepository, stored };
}

describe('models.service preferences', () => {
  it('lists managed models in curated order with Strata as the public provider', async () => {
    const { repo } = makeFakeRepo();
    const service = createModelsService({ repo });
    const result = await service.listModels();

    expect(result.items.map((item) => item.id)).toEqual(['managed-plan', 'openai/gpt-4o-mini']);
    expect(result.items[0]).toMatchObject({
      id: 'managed-plan',
      label: 'Strata Managed',
      provider: 'strata',
      tierAvailability: ['FREE', 'PRO'],
    });
    expect(result.items[1]?.provider).toBe('strata');
  });

  it('defaults every catalog model to enabled when no override exists', async () => {
    const { repo } = makeFakeRepo();
    const service = createModelsService({ repo });
    const prefs = await service.getPreferences('user_1');
    expect(prefs.items).toEqual([
      { modelId: 'openai/gpt-4o-mini', enabled: true },
      { modelId: 'managed-plan', enabled: true },
    ]);
  });

  it('reflects a saved override', async () => {
    const { repo } = makeFakeRepo({ overrides: [{ modelId: 'openai/gpt-4o-mini', enabled: false }] });
    const service = createModelsService({ repo });
    const prefs = await service.getPreferences('user_1');
    expect(prefs.items).toContainEqual({ modelId: 'openai/gpt-4o-mini', enabled: false });
  });

  it('throws 404 for an unknown account', async () => {
    const { repo } = makeFakeRepo();
    const service = createModelsService({ repo });
    await expect(service.getPreferences('nope')).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 404 && e.code === 'account_not_found',
    );
  });

  it('sets a preference and persists it', async () => {
    const { repo, stored } = makeFakeRepo();
    const service = createModelsService({ repo });
    const result = await service.setPreference('user_1', 'openai/gpt-4o-mini', false);
    expect(result).toEqual({ modelId: 'openai/gpt-4o-mini', enabled: false });
    expect(stored.get('openai/gpt-4o-mini')).toBe(false);
  });

  it('rejects a model that is not in the active catalog', async () => {
    const { repo } = makeFakeRepo();
    const service = createModelsService({ repo });
    await expect(service.setPreference('user_1', 'unknown-model', false)).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 404 && e.code === 'unknown_model',
    );
  });
});
