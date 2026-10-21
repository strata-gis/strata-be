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
  /** Hard server-side output ceiling for all managed requests. */
  agentMaxTokens?: number;
  agentToolRounds?: number;
}

const TIER_ORDER: Tier[] = ['FREE', 'PRO', 'ULTRA', 'ENTERPRISE'];

/**
 * Two user-facing chat models — Lite (fast/cheap) and Standard (balanced, the managed default) —
 * plus the infrastructure aliases (`managed-plan` resolver, `openrouter/auto` routing primitive, and
 * the embedding model). Both chat models are available on every tier.
 */
export const CURATED_MODELS: CuratedModel[] = [
  {
    modelId: 'managed-plan',
    label: 'Strata Managed',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 16_384,
    agentToolRounds: 6,
  },
  {
    modelId: 'anthropic/claude-haiku-5.5',
    label: 'Lite',
    kind: 'openrouter',
    category: 'fast',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 16_384,
    agentToolRounds: 6,
  },
  {
    modelId: 'anthropic/claude-sonnet-5.5',
    label: 'Standard',
    kind: 'openrouter',
    category: 'balanced',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 16_384,
    agentToolRounds: 8,
  },
  {
    // Internal routing primitive; never selected by the desktop picker.
    modelId: 'openrouter/auto',
    label: 'Auto',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools'],
  },
  {
    modelId: 'strata-embedding-384',
    label: 'Strata Embeddings 384',
    kind: 'manual',
    category: 'balanced',
    tierMin: 'PRO',
    capabilities: ['embeddings'],
  },
];

/** All curated model ids available at `tier` or below it in the tier hierarchy. */
export function allowedModelsForTier(tier: Tier): string[] {
  const tierRank = TIER_ORDER.indexOf(tier);
  return CURATED_MODELS.filter((model) => TIER_ORDER.indexOf(model.tierMin) <= tierRank).map((model) => model.modelId);
}

/** User-selectable OpenRouter chat models for a tier, excluding aliases and embeddings. */
export function curatedChatModelsForTier(tier: Tier): string[] {
  const tierRank = TIER_ORDER.indexOf(tier);
  return CURATED_MODELS.filter(
    (model) =>
      model.kind === 'openrouter' &&
      model.capabilities.includes('chat') &&
      TIER_ORDER.indexOf(model.tierMin) <= tierRank,
  ).map((model) => model.modelId);
}

/** The fast chat model of the catalog (Lite): short, checked outputs such as agent-job summaries. */
export const FAST_MODEL = CURATED_MODELS.find((model) => model.kind === 'openrouter' && model.category === 'fast')!.modelId;

/** `managed-plan` resolves to Standard on every tier and cannot be overridden by environment. */
export const MANAGED_PLAN_MODEL = 'anthropic/claude-sonnet-5.5';

// Desktop preferences and open agent runs still carry these ids; they keep working on the successor.
const RETIRED_MODELS: Record<string, string> = {
  'google/gemini-3.5-flash': 'anthropic/claude-haiku-5.5',
  'anthropic/claude-sonnet-4.6': 'anthropic/claude-sonnet-5.5',
  'anthropic/claude-opus-4.7': 'anthropic/claude-sonnet-5.5',
};

export function currentModelId(modelId: string): string {
  return RETIRED_MODELS[modelId] ?? modelId;
}

export function maxOutputTokensForModel(modelId: string): number | undefined {
  return CURATED_MODELS.find((model) => model.modelId === modelId)?.agentMaxTokens;
}

export function agentToolRoundsForModel(modelId?: string): number {
  if (!modelId) return 6;
  return CURATED_MODELS.find((model) => model.modelId === modelId)?.agentToolRounds ?? 6;
}
