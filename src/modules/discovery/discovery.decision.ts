import { object } from '../datahub/connectors/catalog.types.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import { VERIFICATION_POLICY } from './discovery.assessment.js';
export const discoveryVersions = { model: 'deterministic-catalog-harness', promptVersion: 'discovery-intent/1', ruleVersion: VERIFICATION_POLICY };
export function discoveryDecision(plan: { id: string; userId: string; workspaceId: string | null; version: number;
  brief: unknown; profile: unknown; coverage: unknown; candidates: Array<{ id: string; data: unknown }>; reviews?: Array<{ decision: unknown }> },
  run?: { id: string; status: string; selection: unknown; metadata: unknown }) {
  const candidates = plan.candidates.map((c) => ({ ...(c.data as DiscoveryCandidate), id: c.id }));
  const checks = candidates.flatMap((c) => c.checks.map((check) => ({ code: `${c.id}:${check.id}`,
    passed: check.passed === true, severity: check.passed ? 'info' : 'warning', message: check.reason,
    level: check.level, unknown: check.passed === null })));
  const profile = object(plan.profile);
  return { schemaVersion: 'strata-decision-case/1', id: run?.id ?? plan.id, tenantId: `user:${plan.userId}`,
    scope: { userId: plan.userId, workspaceId: plan.workspaceId, domain: 'gis-source-discovery' }, workflowType: 'B8.discovery',
    inputRefs: [{ type: 'discovery-plan', uri: `strata:discovery/plans/${plan.id}?version=${plan.version}` }],
    proposal: { brief: plan.brief, profile, candidates, selection: run?.selection ?? null },
    evidence: candidates.map((c) => ({ sourceRef: c.distribution.url, location: c.distribution.typeName,
      description: `${c.sourceName}: ${c.title}`, retrievedAt: c.retrievedAt, license: c.license })), checks,
    riskLevel: checks.some((c) => !c.passed) ? 'high' : 'medium',
    hitl: { deterministic: 'L0', curatedClassification: 'L1', ambiguityAndCorrections: 'L2', automaticL3: false },
    provenance: { ...discoveryVersions, ruleVersion: String(profile.verificationPolicy ?? 'discovery-verification/1'),
      workflowVersion: `${profile.id}/${profile.version}`, planVersion: plan.version },
    review: { status: run ? 'approved' : 'pending', reviewerId: run ? plan.userId : undefined,
      corrections: plan.reviews?.map((r) => r.decision) ?? [] },
    action: { type: 'acquire-selected-gis', target: run?.id ?? plan.id,
      status: !run ? 'pending' : ['SUCCEEDED', 'PARTIAL'].includes(run.status) ? 'executed' : ['FAILED', 'CANCELLED'].includes(run.status) ? 'failed' : 'pending' },
    outcome: { success: run ? ['SUCCEEDED', 'PARTIAL'].includes(run.status) : false,
      coverage: run ? object(run.metadata).coverage : plan.coverage,
      desktop: run ? object(run.metadata).desktopValidation ?? { status: 'pending' } : { status: 'pending' } } };
}
