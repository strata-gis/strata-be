import { FAST_MODEL, MANAGED_PLAN_MODEL } from '../pricing/curated-models.js';
import type { Tier } from '../../generated/prisma/index.js';
import type { ManagedModelRoute } from './gateway.model-routing.js';
import type { ProviderUsage } from './gateway.providers.js';

export const CLAUDE_API_MODELS = {
  [FAST_MODEL]: 'claude-haiku-5-5',
  [MANAGED_PLAN_MODEL]: 'claude-sonnet-5-5',
} as const;

export type AnthropicModel = keyof typeof CLAUDE_API_MODELS;
export interface AnthropicFallbackPlan {
  model: AnthropicModel;
  maxTokens: number;
  toolRounds: number;
}

const FALLBACK_LIMITS: Record<Tier, { maxTokens: number; toolRounds: number }> = {
  FREE: { maxTokens: 1024, toolRounds: 4 },
  PRO: { maxTokens: 2048, toolRounds: 6 },
  ULTRA: { maxTokens: 4096, toolRounds: 8 },
  ENTERPRISE: { maxTokens: 4096, toolRounds: 8 },
};

export function isAnthropicModel(model: string): model is AnthropicModel {
  return Object.hasOwn(CLAUDE_API_MODELS, model);
}

export function planAnthropicFallback(route: ManagedModelRoute, tier: Tier, allowedModels: string[], complex: boolean): AnthropicFallbackPlan | undefined {
  const model = route.requestedModel === 'managed-plan'
    ? (tier !== 'FREE' && complex && allowedModels.includes(MANAGED_PLAN_MODEL) ? MANAGED_PLAN_MODEL : FAST_MODEL)
    : route.primaryModel;
  if (!isAnthropicModel(model) || !allowedModels.includes(model)) return undefined;
  return { model, ...FALLBACK_LIMITS[tier] };
}

// USD per million tokens also equals USD micros per token. The request path stays below
// Haiku's 100k threshold and uses the standard processing tier.
export function anthropicCostMicros(model: AnthropicModel, usage: ProviderUsage): number {
  const haiku = model === FAST_MODEL;
  const input = haiku ? 0.1 : 2;
  const output = haiku ? 0.5 : 10;
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  return Math.ceil(input * (Math.max(0, usage.input_tokens - read - write) + write * 1.25)
    + (haiku ? 0.01 : 0.1) * read + output * usage.output_tokens);
}
