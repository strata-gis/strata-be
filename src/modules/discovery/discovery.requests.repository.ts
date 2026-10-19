import { randomUUID } from 'node:crypto';
import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { conflict, notFound } from '../../core/errors.js';
import { createCreditsWallet } from '../credits/credits.wallet.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';
import { VERIFICATION_POLICY } from './discovery.assessment.js';
import { object } from '../datahub/connectors/catalog.types.js';
export interface DiscoveryPriceSnapshot { catalog_search: number; web_search: number; web_fetch: number; datahub_extract: number }
export interface RequestIdentity { userId: string; key: string; payloadHash: string; kind: string }
export interface SelectionItem { candidateId: string; mode: 'file' | 'service'; maxBytes: number; maxCredits: number; allowUnverifiedContent?: boolean }
export function createDiscoveryRequestsRepository(prisma: Database) {
  const wallet = createCreditsWallet(prisma);
  return {
    findRequest(userId: string, key: string) { return prisma.discoveryRequest.findUnique({ where: { userId_key: { userId, key } } }); },
    async createPlan(identity: RequestIdentity, input: { accountId: string; workspaceId?: string; brief: DiscoveryBrief;
      profile: DiscoveryProfile; budgetCredits: number; prices: DiscoveryPriceSnapshot }) {
      const id = randomUUID();
      return prisma.$transaction(async (tx) => {
        await tx.discoveryRequest.create({ data: { ...identity, resourceId: id } });
        const creditHoldId = await wallet.reserve(tx, input.accountId, input.budgetCredits, 'discovery_search', id);
        return tx.discoveryPlan.create({ data: { id, userId: identity.userId, workspaceId: input.workspaceId,
          brief: toJsonValue(input.brief), profile: toJsonValue({ ...input.profile, verificationPolicy: VERIFICATION_POLICY }), budgetCredits: input.budgetCredits,
          prices: toJsonValue(input.prices), coverage: toJsonValue({ complete: false, covered: [], missing: input.profile.required }),
          creditHoldId, deadline: new Date(Date.now() + 30 * 60_000), expiresAt: new Date(Date.now() + 86_400_000),
          steps: { create: { key: 'search', kind: 'search', input: {}, dispatch: { create: {} } } } } });
      });
    },
    async createSelectedRun(identity: RequestIdentity, input: { accountId: string; planId: string; planVersion: number;
      selection: SelectionItem[]; budgetCredits: number; metadata: unknown }) {
      const id = randomUUID();
      return prisma.$transaction(async (tx) => {
        await tx.discoveryRequest.create({ data: { ...identity, resourceId: id } });
        // Lock against reviews/cancellation while pinning the immutable selection.
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${input.planId} FOR UPDATE`;
        const plan = await tx.discoveryPlan.findFirst({ where: { id: input.planId, userId: identity.userId } });
        if (!plan) throw notFound('Plan not found', 'discovery_plan_not_found');
        if (object(plan.profile).verificationPolicy !== VERIFICATION_POLICY || plan.version !== input.planVersion || !['SUCCEEDED', 'PARTIAL'].includes(plan.status) || plan.cancelRequested || plan.expiresAt <= new Date()) {
          throw conflict('Plan must be refreshed before acquisition', 'discovery_plan_stale');
        }
        const creditHoldId = await wallet.reserve(tx, input.accountId, input.budgetCredits, 'discovery_acquisition', id);
        return tx.discoveryRun.create({ data: { id, userId: identity.userId, brief: plan.brief as never,
          planId: plan.id, planVersion: input.planVersion, selection: toJsonValue(input.selection),
          budgetCredits: input.budgetCredits, metadata: toJsonValue(input.metadata), creditHoldId,
          deadline: new Date(Date.now() + 2 * 60 * 60_000), phase: 'acquisition', planningComplete: true,
          steps: { create: { key: 'execute', kind: 'execute', input: {}, dispatch: { create: {} } } } } });
      });
    },
  };
}
