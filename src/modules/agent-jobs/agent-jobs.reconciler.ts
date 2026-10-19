import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import { MAX_ATTEMPTS, type AgentJobsLeaseRepository } from './agent-jobs.lease.repository.js';
import type { AgentJobsRecoveryRepository } from './agent-jobs.recovery.repository.js';

const UNCLAIMED_AFTER_MS = 120_000;

async function each<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  for (const item of items) await work(item).catch(() => undefined);
}

/**
 * Runs every minute (Cloud Scheduler → `agent-jobs-reconcile`): recovers jobs whose worker died,
 * enforces approval TTLs and deadlines, repairs holds, deletes expired artifacts, sends the outbox.
 */
export function createAgentJobsReconciler(deps: {
  recovery: AgentJobsRecoveryRepository;
  lease: AgentJobsLeaseRepository;
  storage: ArtifactStorage;
  dispatchPending(): Promise<void>;
}) {
  const { recovery, lease } = deps;
  return async function reconcile(): Promise<void> {
    const now = new Date();
    await each(await recovery.staleLeases(), async (job) => {
      if (job.cancelRequested) await lease.finish(job.id, null, { status: 'CANCELLED', errorCode: 'agent_job_cancelled' });
      else if (job.deadline < now) await lease.finish(job.id, null, { status: 'EXPIRED', errorCode: 'agent_job_deadline' });
      else if (job.attempts >= MAX_ATTEMPTS) await lease.finish(job.id, null, { status: 'FAILED', errorCode: 'agent_job_attempts_exhausted' });
      else await recovery.requeueStale(job.id);
    });
    await each(await recovery.expiredApprovals(), (job) =>
      lease.finish(job.id, null, { status: 'EXPIRED', errorCode: 'agent_job_approval_expired' }));
    await each(await recovery.stoppedIdle(), (job) => lease.finish(job.id, null, job.cancelRequested
      ? { status: 'CANCELLED', errorCode: 'agent_job_cancelled' }
      : { status: 'EXPIRED', errorCode: 'agent_job_deadline' }));
    await each(await recovery.unclaimed(new Date(now.getTime() - UNCLAIMED_AFTER_MS)), (job) => recovery.redispatch(job.id, job.generation));
    await each(await recovery.terminalWithOpenHolds(), (job) => lease.settleTerminalHold(job.id));
    await each(await recovery.expiredArtifacts(), async (artifact) => {
      await deps.storage.delete?.(artifact.storagePath).catch(() => undefined);
      await recovery.markArtifactDeleted(artifact.id);
    });
    await deps.dispatchPending();
  };
}
