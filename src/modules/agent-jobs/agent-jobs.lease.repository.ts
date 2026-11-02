import { randomUUID } from 'node:crypto';
import { conflict } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { Database } from '../../core/prisma.js';
import type { AgentJob, Prisma } from '../../generated/prisma/index.js';
import { createCreditsWallet } from '../credits/credits.wallet.js';
import { appendJobEvent, lockJob } from './agent-jobs.event-log.js';
import { assertMetadataOnly } from './agent-jobs.privacy.js';
import { isTerminal, type OperationKind } from './agent-jobs.types.js';

export const LEASE_MS = 90_000;
export const MAX_ATTEMPTS = 3;

export type TerminalStatus = 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'EXPIRED';

export interface TerminalOutcome {
  status: TerminalStatus;
  result?: Record<string, unknown>;
  errorCode?: string;
  error?: string;
}

export type FinishAgentJobInTransaction = (
  tx: Prisma.TransactionClient,
  id: string,
  token: string | null,
  outcome: TerminalOutcome,
) => Promise<AgentJob>;

const leaseUntil = () => new Date(Date.now() + LEASE_MS);

/** Builds the canonical terminal transition so related domain rows can share its transaction. */
export function createFinishAgentJobInTransaction(prisma: Database): FinishAgentJobInTransaction {
  const wallet = createCreditsWallet(prisma);
  return async (tx, id, token, outcome) => {
    if (outcome.result) assertMetadataOnly(outcome.result, 'result');
    await lockJob(tx, id);
    const job = await tx.agentJob.findUniqueOrThrow({ where: { id } });
    if (isTerminal(job.status)) return job;
    if (token !== null && job.leaseToken !== token) throw conflict('Agent job lease lost', 'agent_job_lease_lost');
    await wallet.settle(tx, job.creditHoldId, Math.min(job.spentCredits, job.budgetCredits));
    const finished = await tx.agentJob.update({ where: { id }, data: {
      status: outcome.status, phase: 'done', result: outcome.result ? toJsonValue(outcome.result) : undefined,
      errorCode: outcome.errorCode ?? null, error: outcome.error?.slice(0, 500) ?? null,
      cancelRequested: outcome.status === 'CANCELLED' ? true : undefined,
      pendingGate: null, leaseToken: null, leaseUntil: null, finishedAt: new Date(),
    } });
    await appendJobEvent(tx, id, 'terminal', { status: outcome.status.toLowerCase(), spentCredits: job.spentCredits,
      ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}) });
    return finished;
  };
}

/** Locks the job and proves the caller still owns its lease (generalized from discovery steps). */
async function lockLeased(tx: Prisma.TransactionClient, jobId: string, token: string): Promise<AgentJob> {
  await lockJob(tx, jobId);
  const job = await tx.agentJob.findUniqueOrThrow({ where: { id: jobId } });
  if (job.status !== 'RUNNING' || job.leaseToken !== token || !job.leaseUntil || job.leaseUntil < new Date()) {
    throw conflict('Agent job lease lost', 'agent_job_lease_lost');
  }
  return job;
}

export function createAgentJobsLeaseRepository(prisma: Database) {
  const wallet = createCreditsWallet(prisma);
  const finishInTransaction = createFinishAgentJobInTransaction(prisma);
  return {
    async claim(id: string): Promise<string | undefined> {
      const token = randomUUID();
      const now = new Date();
      const claimed = await prisma.agentJob.updateMany({
        where: { id, attempts: { lt: MAX_ATTEMPTS }, cancelRequested: false, deadline: { gt: now },
          OR: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { lt: now } }] },
        data: { status: 'RUNNING', leaseToken: token, leaseUntil: leaseUntil(), attempts: { increment: 1 } },
      });
      if (!claimed.count) return undefined;
      await prisma.agentJob.updateMany({ where: { id, startedAt: null }, data: { startedAt: now } });
      return token;
    },
    renew(id: string, token: string) {
      return prisma.agentJob.updateMany({ where: { id, status: 'RUNNING', leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: leaseUntil() } });
    },
    /** Stops at a human gate; the credit hold stays open until approval, rejection or expiry. */
    async park(id: string, token: string, gate: string, ttlMs: number, approval: { question: string; details: Record<string, unknown> }) {
      return prisma.$transaction(async (tx) => {
        await lockLeased(tx, id, token);
        const expiresAt = new Date(Date.now() + ttlMs);
        const job = await tx.agentJob.update({ where: { id }, data: { status: 'AWAITING_APPROVAL', phase: 'awaiting_approval',
          pendingGate: gate, approvalExpiresAt: expiresAt, leaseToken: null, leaseUntil: null } });
        await appendJobEvent(tx, id, 'approval_required', { gate, question: approval.question, details: approval.details,
          expiresAt: expiresAt.toISOString() });
        return job;
      });
    },
    /** Gives the job back to the queue after a retryable failure; a new generation gets a new task. */
    async requeue(id: string, token: string, delayMs: number, reason: string) {
      return prisma.$transaction(async (tx) => {
        await lockLeased(tx, id, token);
        await tx.agentJob.update({ where: { id }, data: { status: 'QUEUED', phase: 'queued', leaseToken: null, leaseUntil: null,
          generation: { increment: 1 }, dispatchedAt: null, nextDispatchAt: new Date(Date.now() + delayMs) } });
        await appendJobEvent(tx, id, 'status', { status: 'queued', reason });
      });
    },
    /**
     * Ends the job and settles its hold with what it spent (the rest returns to the balance).
     * Idempotent: a terminal job is returned unchanged. Without a token (reconciler, cancel of an
     * idle job) the lease is not checked.
     */
    async finish(id: string, token: string | null, outcome: TerminalOutcome) {
      return prisma.$transaction((tx) => finishInTransaction(tx, id, token, outcome));
    },
    /**
     * Journals one side effect. A finished operation is replayed (and must have the same input);
     * a running one (after a crash) runs again without a second charge.
     */
    async beginOperation(jobId: string, token: string, key: string, op: { kind: OperationKind; inputHash: string; cost: number }) {
      return prisma.$transaction(async (tx) => {
        const job = await lockLeased(tx, jobId, token);
        const existing = await tx.agentJobOperation.findUnique({ where: { jobId_key: { jobId, key } } });
        if (existing && existing.inputHash !== op.inputHash) throw conflict(`Replay of ${key} diverged from the journal`, 'agent_job_replay_diverged');
        if (existing?.status === 'SUCCEEDED' || existing?.status === 'FAILED') return { op: existing, replay: true, job };
        if (job.cancelRequested) throw conflict('Agent job cancelled', 'agent_job_cancelled');
        if (job.deadline < new Date()) throw conflict('Agent job deadline passed', 'agent_job_deadline');
        if (existing) {
          const op2 = await tx.agentJobOperation.update({ where: { id: existing.id }, data: { attempts: { increment: 1 } } });
          return { op: op2, replay: false, job };
        }
        if (job.spentCredits + op.cost > job.budgetCredits) throw conflict('Agent job budget exhausted', 'agent_job_budget_exhausted');
        const charged = op.cost > 0
          ? await tx.agentJob.update({ where: { id: jobId }, data: { spentCredits: { increment: op.cost } } })
          : job;
        const created = await tx.agentJobOperation.create({ data: { jobId, key, kind: op.kind, status: 'RUNNING',
          inputHash: op.inputHash, costCredits: op.cost, attempts: 1 } });
        return { op: created, replay: false, job: charged };
      });
    },
    async finishOperation(jobId: string, token: string, opId: string, outcome: { output?: unknown; errorCode?: string; extraCredits: number }) {
      if (outcome.output !== undefined) assertMetadataOnly(outcome.output, 'operation output');
      return prisma.$transaction(async (tx) => {
        const job = await lockLeased(tx, jobId, token);
        const extra = Math.max(0, Math.min(outcome.extraCredits, job.budgetCredits - job.spentCredits));
        if (extra > 0) await tx.agentJob.update({ where: { id: jobId }, data: { spentCredits: { increment: extra } } });
        return tx.agentJobOperation.update({ where: { id: opId }, data: {
          status: outcome.errorCode ? 'FAILED' : 'SUCCEEDED', errorCode: outcome.errorCode ?? null,
          output: outcome.output === undefined ? undefined : toJsonValue(outcome.output),
          costCredits: { increment: extra }, finishedAt: new Date(),
        } });
      });
    },
    /** Records credits already spent by an operation that failed and will be retried. */
    async chargeOperation(jobId: string, token: string, opId: string, credits: number) {
      return prisma.$transaction(async (tx) => {
        const job = await lockLeased(tx, jobId, token);
        const extra = Math.max(0, Math.min(credits, job.budgetCredits - job.spentCredits));
        if (!extra) return;
        await tx.agentJob.update({ where: { id: jobId }, data: { spentCredits: { increment: extra } } });
        await tx.agentJobOperation.update({ where: { id: opId }, data: { costCredits: { increment: extra } } });
      });
    },
    /** A terminal job whose hold is still open (should not happen; repaired by the reconciler). */
    async settleTerminalHold(id: string) {
      return prisma.$transaction(async (tx) => {
        await lockJob(tx, id);
        const job = await tx.agentJob.findUniqueOrThrow({ where: { id } });
        if (isTerminal(job.status)) await wallet.settle(tx, job.creditHoldId, Math.min(job.spentCredits, job.budgetCredits));
      });
    },
    async progress(jobId: string, token: string, phase: string, done: number, total: number) {
      return prisma.$transaction(async (tx) => {
        await lockLeased(tx, jobId, token);
        await tx.agentJob.update({ where: { id: jobId }, data: { phase, progressDone: done, progressTotal: total } });
        await appendJobEvent(tx, jobId, 'progress', { phase, done, total });
      });
    },
    async event(jobId: string, token: string, type: 'warning' | 'artifact', data: Record<string, unknown>) {
      return prisma.$transaction(async (tx) => {
        await lockLeased(tx, jobId, token);
        await appendJobEvent(tx, jobId, type, data);
      });
    },
  };
}

export type AgentJobsLeaseRepository = ReturnType<typeof createAgentJobsLeaseRepository>;
