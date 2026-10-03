import type { Tier } from '../../generated/prisma/index.js';
import {
  managedPlanModelForTier,
  maxOutputTokensForModel,
} from '../pricing/curated-models.js';

export interface ManagedModelRoute {
  requestedModel: string;
  primaryModel: string;
  candidateModels: string[];
  maxOutputTokens: number;
}

/**
 * Resolves every managed request before it reaches an upstream adapter. Infrastructure aliases
 * never escape this boundary, which keeps entitlement, fallback and billing tied to real models.
 */
export function resolveManagedModelRoute(tier: Tier, requestedModel?: string): ManagedModelRoute {
  const requested = requestedModel || 'managed-plan';
  const primaryModel = requested === 'managed-plan' ? managedPlanModelForTier(tier) : requested;
  // A selected model is a contract: provider recovery must never switch models.
  const candidateModels = [primaryModel];
  const maxOutputTokens = maxOutputTokensForModel(primaryModel) ?? 16_384;
  return { requestedModel: requested, primaryModel, candidateModels, maxOutputTokens };
}

export function usesManagedFallback(route: ManagedModelRoute): boolean {
  return route.candidateModels.some((model) => model !== route.primaryModel);
}
