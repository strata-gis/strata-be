import { describe, expect, it, vi } from 'vitest';
import { ALL_TOOL_IDS } from '../../src/core/tools.js';
import { createFeatureFlagsService } from '../../src/modules/feature-flags/feature-flags.service.js';

function makeService(allowedTools: string[]) {
  const repo = {
    findPlanByTier: vi.fn(async () => ({
      tier: 'FREE',
      monthlyCredits: 0,
      rateLimitPerMin: 20,
      allowedModels: ['managed-plan'],
      allowedTools,
    })),
  };
  return createFeatureFlagsService({ repo: repo as never });
}

describe('feature-flags catalog', () => {
  it('expands Plan aliases without unlocking the rest of the tool catalog', async () => {
    const service = makeService(['search']);
    const features = await service.getFeatures('FREE');
    expect(features.allowedTools).toEqual(expect.arrayContaining(['search_workspace', 'web_search', 'web_fetch', 'catalog_search', 'discovery_resolve']));
    expect(features.allowedTools).not.toContain('run_python');
    expect(features.allowedTools).not.toContain('echo');
    await expect(service.isToolAllowedForTier('FREE', 'web_search')).resolves.toBe(true);
    await expect(service.isToolAllowedForTier('FREE', 'run_python')).resolves.toBe(false);
  });

  it('keeps datahub_extract off a FREE-style catalog that omits it', async () => {
    const service = makeService([...ALL_TOOL_IDS].filter((tool) => tool !== 'datahub_extract'));
    const features = await service.getFeatures('FREE');
    expect(features.allowedTools).toContain('run_python');
    expect(features.allowedTools).not.toContain('datahub_extract');
    await expect(service.isToolAllowedForTier('FREE', 'datahub_extract')).resolves.toBe(false);
    await expect(service.isToolAllowedForTier('FREE', 'run_python')).resolves.toBe(true);
  });

  it('keeps trees_detect off a FREE-style catalog that omits it', async () => {
    const service = makeService([...ALL_TOOL_IDS].filter((tool) => tool !== 'trees_detect'));
    const features = await service.getFeatures('FREE');
    expect(features.allowedTools).not.toContain('trees_detect');
    await expect(service.isToolAllowedForTier('FREE', 'trees_detect')).resolves.toBe(false);
  });
});
