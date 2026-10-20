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
 * Three user-facing chat models — Lite (fast/cheap), Standard (balanced), Pro (frontier) — plus the
 * infrastructure aliases (`managed-plan` tier resolver, `openrouter/auto` routing primitive, and
 * the embedding model). Lite is available on FREE; Standard and Pro unlock on PRO and above.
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
    modelId: 'google/gemini-3.5-flash',
    label: 'Lite',
    kind: 'openrouter',
    category: 'fast',
    tierMin: 'FREE',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 16_384,
    agentToolRounds: 6,
  },
  {
    modelId: 'anthropic/claude-sonnet-4.6',
    label: 'Standard',
    kind: 'openrouter',
    category: 'balanced',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 16_384,
    agentToolRounds: 8,
  },
  {
    modelId: 'anthropic/claude-opus-4.7',
    label: 'Pro',
    kind: 'openrouter',
    category: 'premium',
    tierMin: 'PRO',
    capabilities: ['chat', 'streaming', 'tools', 'vision'],
    agentMaxTokens: 32_768,
    agentToolRounds: 10,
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

/** The managed alias is deliberately tier-sensitive and cannot be overridden by environment. */
export function managedPlanModelForTier(tier: Tier): string {
  if (tier === 'FREE') return 'google/gemini-3.5-flash';
  // Opus stays available as an explicit Pro selection. The alias uses Standard so a long tool
  // session does not reserve a frontier model's in-flight budget by default.
  return 'anthropic/claude-sonnet-4.6';
}

export function maxOutputTokensForModel(modelId: string): number | undefined {
  return CURATED_MODELS.find((model) => model.modelId === modelId)?.agentMaxTokens;
}

export function agentToolRoundsForModel(modelId?: string): number {
  if (!modelId) return 6;
  return CURATED_MODELS.find((model) => model.modelId === modelId)?.agentToolRounds ?? 6;
}
