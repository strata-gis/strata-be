import { randomUUID } from 'node:crypto';
import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { coverageFor, rankCandidate, type DiscoveryCandidate } from './discovery.candidates.js';
import type { DiscoveryProfile } from './discovery.profiles.js';
import { discoveryDecision, discoveryVersions } from './discovery.decision.js';
import { refreshEligibility } from './discovery.assessment.js';
import { shortlist } from './discovery.shortlist.js';
import type { RequestIdentity } from './discovery.requests.repository.js';
import type { UserContext } from '../auth/auth.types.js';
export interface ReviewInput {
  planVersion: number; reason: string; workspaceId?: string;
  evidence?: Array<{ sourceRef: string; description: string }>;
  corrections?: Array<{ candidateId: string; requirements: string[] }>;
  selection?: Array<{ candidateId: string; mode: 'file' | 'service' }>;
  outcome?: Record<string, unknown>;
}
export function createDiscoveryReviewsRepository(prisma: Database) {
  return {
    findReview(id: string, userId: string) { return prisma.discoveryReview.findFirst({ where: { id, userId } }); },
    async createReview(identity: RequestIdentity, user: UserContext, kind: 'plans' | 'runs', resourceId: string, input: ReviewInput) {
      return prisma.$transaction(async (tx) => {
        const id = randomUUID();
        await tx.discoveryRequest.create({ data: { ...identity, resourceId: id } });
        const run = kind === 'runs' ? await tx.discoveryRun.findFirst({ where: { id: resourceId, userId: user.id } }) : null;
        if (kind === 'runs' && !run?.planId) throw notFound('Selected run not found');
        const planId = run?.planId ?? resourceId;
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${planId} FOR UPDATE`;
        const plan = await tx.discoveryPlan.findFirst({ where: { id: planId, userId: user.id }, include: { candidates: true } });
        if (!plan) throw notFound('Plan not found');
        if (input.workspaceId && input.workspaceId !== plan.workspaceId) throw conflict('Review workspace differs from plan', 'discovery_workspace_conflict');
        if ((run?.planVersion ?? plan.version) !== input.planVersion) throw conflict('Review version changed', 'discovery_plan_stale');
        if (['QUEUED', 'RUNNING'].includes((run ?? plan).status)) throw conflict('Wait for completion before reviewing', 'discovery_review_not_ready');
        if (input.outcome && !run) throw badRequest('Desktop outcome requires a run');
        if ((input.corrections?.length || input.selection) && (run || !input.evidence?.length)) throw badRequest('Correct the plan with supporting evidence before starting a new run');
        const stored = object(run?.metadata).candidates;
        const historical = run && Array.isArray(stored) ? { ...plan, version: run.planVersion!, candidates: stored.map((c) => ({ id: String(object(c).id), data: c })) } : plan;
        const before = discoveryDecision(historical, run ?? undefined);
        const profile = plan.profile as unknown as DiscoveryProfile;
        const allowed = [...profile.required, ...profile.complementary];
        const candidates = plan.candidates.map((row) => ({ ...row, candidate: row.data as unknown as DiscoveryCandidate }));
        const selectedIds = new Set<string>();
        for (const item of input.selection ?? []) {
          const candidate = candidates.find((c) => c.id === item.candidateId)?.candidate;
          if (!candidate || selectedIds.has(item.candidateId) || !candidate.modes.includes(item.mode)) throw badRequest('Invalid corrected selection');
          selectedIds.add(item.candidateId);
        }
        const distinct = new Set<string>();
        for (const correction of input.corrections ?? []) {
          const row = candidates.find((c) => c.id === correction.candidateId);
          if (!row || distinct.has(row.id) || correction.requirements.some((r) => !allowed.includes(r))) throw badRequest('Invalid candidate correction');
          distinct.add(row.id);
          row.candidate.requirements = [...new Set(correction.requirements)];
          // A human thematic correction never overrides availability, publisher, license or spatial checks.
          row.candidate.checks.push({ id: 'human_classification', level: 'L2', passed: true, reason: input.reason, evidence: input.evidence![0]!.sourceRef });
          rankCandidate(refreshEligibility(row.candidate), profile);
          await tx.discoveryCandidate.update({ where: { id: row.id }, data: { data: toJsonValue(row.candidate), rank: row.candidate.rank } });
        }
        const changed = distinct.size > 0 || selectedIds.size > 0;
        const version = plan.version + (changed ? 1 : 0);
        if (changed) await tx.discoveryPlan.update({ where: { id: planId }, data: { version,
          coverage: toJsonValue(coverageFor(profile, shortlist(candidates.map((c) => c.candidate), profile))) } });
        const decision = { schemaVersion: 'strata-expert-decision/1', sourceInput: before.inputRefs, aiProposal: before.proposal,
          humanDecision: { corrections: input.corrections ?? [], selection: input.selection ?? run?.selection ?? null }, correctionReason: input.reason,
          evidence: input.evidence ?? before.evidence, reviewerId: user.id, reviewerRole: user.role,
          modelVersion: discoveryVersions.model, promptVersion: discoveryVersions.promptVersion, ruleSetVersion: before.provenance.ruleVersion,
          decisionTimestamp: new Date().toISOString(), downstreamOutcome: input.outcome ?? null,
          scope: { userId: user.id, workspaceId: plan.workspaceId, domain: 'gis-source-discovery' },
          planVersion: run?.planVersion ?? version, previousPlanVersion: input.planVersion, hitl: 'L2', groundTruth: false };
        if (run && input.outcome) await tx.discoveryRun.update({ where: { id: run.id }, data: {
          metadata: toJsonValue({ ...object(run.metadata), desktopValidation: { ...input.outcome, reportedBy: user.id, reviewId: id, verifiedByServer: false } }) } });
        return tx.discoveryReview.create({ data: { id, userId: user.id, workspaceId: plan.workspaceId, planId,
          runId: run?.id, decision: toJsonValue(decision) } });
      });
    },
  };
}
