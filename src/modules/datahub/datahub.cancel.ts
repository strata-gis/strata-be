import { conflict, notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { DataHubRepository } from './datahub.repository.js';

/** How often a running job looks whether it was cancelled. */
export const JOB_CANCEL_POLL_MS = 3_000;

/** Thrown by a job that finished after the user cancelled it: its result is discarded. */
export const jobCancelled = () => conflict('The job was cancelled', 'job_cancelled');

/**
 * Cancels Data Hub and trees jobs. Strata Desktop calls it when the user presses Stop, so a job
 * nobody waits for stops spending quota; the credit hold is released at once.
 */
export function createDataJobCancellation(deps: {
  repo: Pick<DataHubRepository, 'findJobForUser' | 'cancelJob' | 'findJobStatus'>;
  creditsService: Pick<CreditsService, 'release'>;
}) {
  return {
    async cancel(user: UserContext, id: string, kind: 'datahub' | 'trees') {
      const job = await deps.repo.findJobForUser(id, user.id);
      const isTrees = job?.kind === 'TREES_DETECT';
      if (!job || isTrees !== (kind === 'trees')) {
        throw notFound(kind === 'trees' ? 'Trees job not found' : 'Data Hub job not found', `${kind}_job_not_found`);
      }
      const cancelled = await deps.repo.cancelJob(id, user.id);
      if (cancelled.count > 0 && job.creditHoldId) await deps.creditsService.release(job.creditHoldId);
      // Already finished: report how it ended.
      const status = cancelled.count > 0 ? 'CANCELLED' : ((await deps.repo.findJobStatus(id))?.status ?? job.status);
      return { id, status };
    },

    /** Aborts the signal once the job is cancelled; call stop() when the work ends. */
    watch(jobId: string, intervalMs = JOB_CANCEL_POLL_MS) {
      const controller = new AbortController();
      const timer = setInterval(() => {
        deps.repo.findJobStatus(jobId)
          .then((row) => {
            if (row?.status === 'CANCELLED') controller.abort();
          })
          .catch(() => undefined);
      }, intervalMs);
      timer.unref?.();
      return { signal: controller.signal, stop: () => clearInterval(timer) };
    },
  };
}

export type DataJobCancellation = ReturnType<typeof createDataJobCancellation>;
