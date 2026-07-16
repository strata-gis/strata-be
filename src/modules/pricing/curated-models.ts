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
  /** Defaults used only for interactive tool agents, never for simple chat. */
  agentMaxTokens?: number;
  agentToolRounds?: number;
}

const TIER_ORDER: Tier[] = ['FREE', 'PRO', 'ULTRA', 'ENTERPRISE'];

/**
 * Three user-facing chat models — Lite (fast/cheap), Standard (balanced), Pro (frontier) — plus the
 * infrastructure aliases (`managed-plan` default, `openrouter/auto` as the Pro fallback router, and
 * the embedding model). Lite is available on FREE with the signup starter credits; Standard and Pro
 * unlock on the first credit purchase (account bumped FREE → PRO). No ULTRA-gated models: any paid
 * account reaches every chat model, it just spends more credits on the pricier ones.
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
    // Fallback router for the Pro tier when the primary frontier model is unavailable.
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
