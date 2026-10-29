import { isAppError } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import type { ChatModelPort } from './ai/chat-model.port.js';
import { createJobFiles } from './agent-jobs.files.js';
import { MAX_ATTEMPTS, type AgentJobsLeaseRepository, type TerminalOutcome } from './agent-jobs.lease.repository.js';
import { createOperationJournal, isRetryableJobError } from './agent-jobs.operation.js';
import type { AgentRegistry } from './agent-jobs.registry.js';
import type { AgentJobsRepository } from './agent-jobs.repository.js';
import type { AgentJobContext } from './agent-jobs.types.js';

const HEARTBEAT_MS = 20_000;
const STOP_POLL_MS = 3_000;
const CANCELLED = 'agent_job_cancelled';
const DEADLINE = 'agent_job_deadline';

export interface AgentJobsWorkerDeps {
  repo: AgentJobsRepository;
  lease: AgentJobsLeaseRepository;
  registry: AgentRegistry;
  storage: ArtifactStorage;
  getUserContext(userId: string): Promise<UserContext | null>;
  createModel(user: UserContext, jobId: string): ChatModelPort;
  approvalTtlMs: number;
  artifactTtlMs: number;
  /** Sends queued jobs to the task queue (after a requeue). */
  dispatchPending(): Promise<void>;
}

function stopReason(signal: AbortSignal): string | null {
  if (!signal.aborted) return null;
  const reason = signal.reason as Error | undefined;
  return reason?.message === DEADLINE ? DEADLINE : CANCELLED;
}

/** Cloud Task handler for `agent-job-run`: claims the job, runs its graph, parks or finishes it. */
export function createAgentJobsWorker(deps: AgentJobsWorkerDeps) {
  const { repo, lease } = deps;

  async function fail(jobId: string, token: string, error: unknown, signal: AbortSignal, attempts: number) {
    const stopped = stopReason(signal);
    if (isAppError(error) && error.code === 'agent_job_lease_lost') return;
    let outcome: TerminalOutcome;
    if (stopped === CANCELLED || (isAppError(error) && error.code === CANCELLED)) outcome = { status: 'CANCELLED', errorCode: CANCELLED };
    else if (stopped === DEADLINE || (isAppError(error) && error.code === DEADLINE)) outcome = { status: 'EXPIRED', errorCode: DEADLINE };
    else if (isRetryableJobError(error) && attempts < MAX_ATTEMPTS) {
      await lease.requeue(jobId, token, attempts * 10_000, isAppError(error) ? error.code : 'retryable_error');
      await deps.dispatchPending();
      return;
    } else {
      outcome = { status: 'FAILED', errorCode: isAppError(error) ? error.code : 'agent_job_failed',
        error: error instanceof Error ? error.message : String(error) };
    }
    await lease.finish(jobId, token, outcome);
  }

  return async function processRun({ jobId }: { jobId: string }): Promise<void> {
    const job = await repo.findJob(jobId);
    if (!job || (job.status !== 'QUEUED' && job.status !== 'RUNNING')) return;
    const definition = deps.registry.get(job.agentId, job.agentVersion);
    if (!definition) {
      await lease.finish(jobId, null, { status: 'FAILED', errorCode: 'agent_definition_missing' });
      return;
    }
    const token = await lease.claim(jobId);
    if (!token) return;
    const user = await deps.getUserContext(job.userId);
    if (!user || user.status !== 'ACTIVE') {
      await lease.finish(jobId, token, { status: 'FAILED', errorCode: 'agent_job_user_inactive' });
      return;
    }
    const controller = new AbortController();
    const heartbeat = setInterval(() => { void lease.renew(jobId, token).catch(() => undefined); }, HEARTBEAT_MS);
    const monitor = setInterval(() => {
      void repo.findJob(jobId).then((current) => {
        if (current?.cancelRequested) controller.abort(new Error(CANCELLED));
        else if (current && current.deadline < new Date()) controller.abort(new Error(DEADLINE));
      }).catch(() => undefined);
    }, STOP_POLL_MS);
    try {
      const files = createJobFiles({ storage: deps.storage, repo, jobId, ttlMs: deps.artifactTtlMs });
      const context: AgentJobContext = {
        job: { id: job.id, workspaceId: job.workspaceId, agentId: job.agentId, agentVersion: job.agentVersion, input: job.input as Record<string, unknown>,
          approvedGates: job.approvedGates, prices: job.prices as Record<string, number>, createdAt: job.createdAt },
        user,
        signal: controller.signal,
        op: createOperationJournal({ lease, files, jobId, token, signal: controller.signal }),
        model: deps.createModel(user, jobId),
        files,
        progress: (phase, done, total) => lease.progress(jobId, token, phase, done, total),
        warn: (code, data = {}) => lease.event(jobId, token, 'warning', { code, ...data }),
      };
      const outcome = await definition.createRunner().run(context);
      if (outcome.kind === 'awaiting_approval') {
        await lease.park(jobId, token, outcome.gate, deps.approvalTtlMs, { question: outcome.question, details: outcome.details });
      } else {
        await lease.finish(jobId, token, { status: outcome.status, result: outcome.result });
      }
    } catch (error) {
      const attempts = (await repo.findJob(jobId))?.attempts ?? MAX_ATTEMPTS;
      await fail(jobId, token, error, controller.signal, attempts).catch(() => undefined);
    } finally {
      clearInterval(heartbeat);
      clearInterval(monitor);
    }
  };
}

export type AgentJobsWorker = ReturnType<typeof createAgentJobsWorker>;
