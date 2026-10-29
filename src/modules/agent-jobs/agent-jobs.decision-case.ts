import type { AgentJobSnapshot } from './agent-jobs.types.js';

export interface DecisionEvidence {
  id: string;
  sourceRef: string;
  description: string;
  retrievedAt: string;
  license: string;
  method: string;
  sha256?: string;
}

export interface DecisionCheck {
  code: string;
  passed: boolean;
  severity: 'info' | 'warning' | 'error';
  message: string;
  level: 'L0' | 'L1' | 'L2';
}

/**
 * `strata-decision-case/1` for an agent job (same contract as discovery): what went in, which
 * evidence and checks support the output, who approved what, and every version involved.
 * Deterministic for a given journal so replays write identical bytes.
 */
export function buildDecisionCase(input: {
  job: AgentJobSnapshot;
  userId: string;
  inputRefs: Array<{ type: string; uri: string; sha256?: string }>;
  proposal: Record<string, unknown>;
  evidence: DecisionEvidence[];
  checks: DecisionCheck[];
  model: string | null;
  promptVersion: string;
  ruleVersion: string;
  actionType: string;
}) {
  const failed = input.checks.filter((check) => !check.passed);
  return {
    schemaVersion: 'strata-decision-case/1',
    id: input.job.id,
    tenantId: `workspace:${input.job.workspaceId}`,
    scope: { userId: input.userId, workspaceId: input.job.workspaceId, domain: 'agent-job' },
    workflowType: `agent.${input.job.agentId}`,
    inputRefs: input.inputRefs,
    proposal: input.proposal,
    evidence: input.evidence,
    checks: input.checks,
    riskLevel: failed.some((check) => check.severity === 'error') ? 'high' : failed.length ? 'medium' : 'low',
    hitl: { deterministic: 'L0', modelSummary: 'L1', approvalsAndCorrections: 'L2', automaticL3: false },
    provenance: {
      agentId: input.job.agentId,
      agentVersion: input.job.agentVersion,
      promptVersion: input.promptVersion,
      ruleVersion: input.ruleVersion,
      model: input.model,
      revision: process.env.K_REVISION ?? process.env.GIT_SHA ?? 'dev',
    },
    review: { status: input.job.approvedGates.length ? 'approved' : 'not_required', gates: input.job.approvedGates },
    action: { type: input.actionType, target: `strata:agent-jobs/${input.job.id}`, status: 'executed' },
    outcome: { success: failed.every((check) => check.severity !== 'error'), createdAt: input.job.createdAt.toISOString() },
  };
}

export type DecisionCase = ReturnType<typeof buildDecisionCase>;
