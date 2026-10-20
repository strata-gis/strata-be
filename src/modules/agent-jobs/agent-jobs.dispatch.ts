import type { TaskQueue } from '../../core/tasks.js';
import type { AgentJobsRecoveryRepository } from './agent-jobs.recovery.repository.js';

/** Outbox on the job row: queued jobs without a sent task get one task per dispatch generation. */
export function createAgentJobsDispatcher(deps: { recovery: AgentJobsRecoveryRepository; taskQueue: TaskQueue }) {
  return async function dispatchPending(): Promise<void> {
    for (const job of await deps.recovery.pendingDispatches()) {
      try {
        await deps.taskQueue.enqueue({ kind: 'agent-job-run', payload: { jobId: job.id }, taskId: `agent-job-${job.id}-${job.generation}` });
        await deps.recovery.markDispatched(job.id, job.generation);
      } catch (error) {
        await deps.recovery.markDispatched(job.id, job.generation, error instanceof Error ? error.message : String(error));
      }
    }
  };
}
