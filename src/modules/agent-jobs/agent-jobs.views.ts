import type { AgentJob, AgentJobArtifact, AgentJobEvent, AgentJobStatus } from '../../generated/prisma/index.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import { isTerminal } from './agent-jobs.types.js';
import type { AgentJobArtifactView, AgentJobEventView, AgentJobView } from './agent-jobs.view-schema.js';

type StatusView = AgentJobView['status'];

export function statusView(status: AgentJobStatus): StatusView {
  return status.toLowerCase() as StatusView;
}

const LABELS: Record<string, string> = {
  created: 'Job created',
  status: 'Status changed',
  progress: 'Progress',
  approval_required: 'Approval needed',
  approved: 'Approved',
  rejected: 'Rejected',
  artifact: 'File ready',
  warning: 'Warning',
  cancel_requested: 'Cancellation requested',
  terminal: 'Finished',
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function eventView(event: Pick<AgentJobEvent, 'seq' | 'type' | 'data' | 'createdAt'>): AgentJobEventView {
  const data = record(event.data);
  const phase = typeof data.phase === 'string' ? `: ${data.phase}` : '';
  return { seq: event.seq, type: event.type, at: event.createdAt.toISOString(), label: `${LABELS[event.type] ?? event.type}${phase}`, data };
}

/** `approvalEvent` is the latest approval_required event, which carries the question shown to the user. */
export function jobView(job: AgentJob, approvalEvent?: Pick<AgentJobEvent, 'data'> | null): AgentJobView {
  const terminal = isTerminal(job.status);
  const approvalData = record(approvalEvent?.data);
  return {
    id: job.id,
    agentId: job.agentId,
    agentVersion: job.agentVersion,
    executorKind: job.executorKind.toLowerCase() as AgentJobView['executorKind'],
    status: statusView(job.status),
    terminal,
    phase: job.phase,
    progress: { done: job.progressDone, total: job.progressTotal },
    approval: job.status === 'AWAITING_APPROVAL' && job.pendingGate ? {
      gate: job.pendingGate,
      question: typeof approvalData.question === 'string' ? approvalData.question : `Approve ${job.pendingGate}?`,
      details: record(approvalData.details),
      expiresAt: job.approvalExpiresAt?.toISOString() ?? null,
    } : null,
    budget: { maxCredits: job.budgetCredits, spentCredits: job.spentCredits, reservedCredits: terminal ? 0 : job.budgetCredits - job.spentCredits },
    lastSeq: job.eventSeq,
    error: job.errorCode ? { code: job.errorCode } : null,
    context: { origin: job.origin, chatSessionId: job.chatSessionId, clientSessionId: job.clientSessionId, workspaceId: job.workspaceId },
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

/** Download URLs are signed again on every read so links in a chat never go stale before expiry. */
export async function artifactViews(artifacts: AgentJobArtifact[], storage: ArtifactStorage): Promise<AgentJobArtifactView[]> {
  const now = Date.now();
  return Promise.all(artifacts.filter((artifact) => artifact.downloadable).map(async (artifact) => {
    const expired = artifact.expiresAt.getTime() <= now;
    return {
      name: artifact.name,
      role: artifact.role,
      format: artifact.format.toLowerCase(),
      contentType: artifact.contentType,
      sizeBytes: Number(artifact.sizeBytes),
      sha256: artifact.sha256,
      expiresAt: artifact.expiresAt.toISOString(),
      downloadUrl: expired ? null : await storage.signedUrl(artifact.storagePath, artifact.expiresAt),
      expired,
    };
  }));
}
