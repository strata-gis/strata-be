import { createHash } from 'node:crypto';
import { createAppError, isAppError } from '../../core/errors.js';
import { canonical } from '../../core/idempotency.js';
import type { AgentJobsLeaseRepository } from './agent-jobs.lease.repository.js';
import type { JobFiles } from './agent-jobs.files.js';
import { shouldSpill } from './agent-jobs.privacy.js';
import type { JobOperation } from './agent-jobs.types.js';

type StoredOutput = { inline: unknown } | { spilled: true; path: string; sha256: string; sizeBytes: number };

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Errors worth another attempt by a fresh worker: aborted calls, timeouts and upstream hiccups. */
export function isRetryableJobError(error: unknown): boolean {
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return true;
  if (isAppError(error)) return RETRYABLE_STATUS.has(error.statusCode) && !error.code.startsWith('agent_job_');
  return false;
}

function hashInput(input: unknown): string {
  return createHash('sha256').update(canonical(input ?? null)).digest('hex');
}

/**
 * Durable `op()` for agent graphs (generalized from the discovery harness): each side effect is
 * journaled once per job and key, so a retried or resumed run replays results instead of
 * redoing work or charging twice.
 */
export function createOperationJournal(deps: {
  lease: Pick<AgentJobsLeaseRepository, 'beginOperation' | 'finishOperation' | 'chargeOperation'>;
  files: JobFiles;
  jobId: string;
  token: string;
  signal: AbortSignal;
}): JobOperation {
  async function restore(output: unknown): Promise<unknown> {
    const stored = output as StoredOutput | null;
    if (stored && 'spilled' in stored) return deps.files.readJson(stored.path, stored.sha256);
    return stored ? stored.inline : null;
  }

  return async function op<T>(key: string, options: Parameters<JobOperation>[1], work: Parameters<JobOperation>[2]): Promise<T> {
    deps.signal.throwIfAborted();
    const started = await deps.lease.beginOperation(deps.jobId, deps.token, key,
      { kind: options.kind, inputHash: hashInput(options.input), cost: options.cost ?? 0 });
    if (started.replay) {
      if (started.op.status === 'FAILED') {
        throw createAppError({ code: started.op.errorCode ?? 'agent_job_operation_failed', statusCode: 500, message: `Operation ${key} failed` });
      }
      return await restore(started.op.output) as T;
    }
    let charged = 0;
    const context = {
      remainingCredits: Math.max(0, started.job.budgetCredits - started.job.spentCredits),
      signal: deps.signal,
      charge(credits: number) { charged += Math.max(0, Math.ceil(credits)); },
    };
    try {
      const value = await work(context) as T;
      const output: StoredOutput = shouldSpill(value, options.kind) ? await deps.files.spill(key, value) : { inline: value ?? null };
      await deps.lease.finishOperation(deps.jobId, deps.token, started.op.id, { output, extraCredits: charged });
      return value;
    } catch (error) {
      if (isRetryableJobError(error) || (isAppError(error) && error.code === 'agent_job_lease_lost')) {
        if (charged) await deps.lease.chargeOperation(deps.jobId, deps.token, started.op.id, charged).catch(() => undefined);
      } else {
        const errorCode = isAppError(error) ? error.code : 'agent_job_operation_failed';
        await deps.lease.finishOperation(deps.jobId, deps.token, started.op.id, { errorCode, extraCredits: charged }).catch(() => undefined);
      }
      throw error;
    }
  } as JobOperation;
}
