import type { Tier } from '../../generated/prisma/index.js';

export type ModelCategory = 'fast' | 'balanced' | 'premium';

/**
 * Curated model allowlist for the managed gateway. `kind: 'openrouter'` entries are priced by the
 * pricing-sync background job (src/modules/pricing/pricing-sync.service.ts) against the live
 * OpenRouter catalog. `kind: 'manual'` entries — the `managed-plan` alias, the `openrouter/auto`
 * meta-router, and the Strata embedding model — have no single fixed upstream price, so sync skips
 * them and they keep whatever credits are set by the seed/admin catalog.
 */
export interface CuratedModel {
  modelId: string;
  label: string;
  kind: 'openrouter' | 'manual';
  category: ModelCategory;
  tierMin: Tier;
  capabilities: string[];
}

const TIER_ORDER: Tier[] = ['FREE', 'PRO', 'ULTRA', 'ENTERPRISE'];

export const CURATED_MODELS: CuratedModel[] = [
  {
    modelId: 'managed-plan',
    label: 'Strata Managed',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
  },
  {
    modelId: 'openai/gpt-4o-mini',
    label: 'GPT-4o mini',
    kind: 'openrouter',
    category: 'fast',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
  },
  {
    modelId: 'google/gemini-3.5-flash',
    label: 'Gemini 3.5 Flash',
    kind: 'openrouter',
    category: 'fast',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
  },
  {
    modelId: 'deepseek/deepseek-v4-flash',
    label: 'DeepSeek V4 Flash',
    kind: 'openrouter',
    category: 'fast',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'openrouter/auto',
    label: 'OpenRouter Auto',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'anthropic/claude-sonnet-4.6',
    label: 'Claude Sonnet 4.6',
    kind: 'openrouter',
    category: 'balanced',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
  },
  {
    modelId: 'anthropic/claude-opus-4.7',
    label: 'Claude Opus 4.7',
    kind: 'openrouter',
    category: 'premium',
    tierMin: 'ULTRA',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
  },
  {
    modelId: 'deepseek/deepseek-r1',
    label: 'DeepSeek R1',
    kind: 'openrouter',
    category: 'premium',
    tierMin: 'ULTRA',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'qwen/qwen3-235b-a22b',
    label: 'Qwen3 235B',
    kind: 'openrouter',
    category: 'premium',
    tierMin: 'ULTRA',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'moonshotai/kimi-k2',
    label: 'Kimi K2',
    kind: 'openrouter',
    category: 'premium',
    tierMin: 'ULTRA',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'strata-embedding-384',
    label: 'Strata Embeddings 384',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'ULTRA',
    capabilities: ['embeddings'],
  },
];

/** All curated model ids available at `tier` or below it in the tier hierarchy. */
export function allowedModelsForTier(tier: Tier): string[] {
  const tierRank = TIER_ORDER.indexOf(tier);
  return CURATED_MODELS.filter((model) => TIER_ORDER.indexOf(model.tierMin) <= tierRank).map((model) => model.modelId);
}
