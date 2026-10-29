import type { Database } from '../../core/prisma.js';
import { appendJobEvent } from './agent-jobs.event-log.js';
import { TERMINAL_STATUSES } from './agent-jobs.types.js';

const DISPATCH_RETRY_MS = 30_000;

/** Queries and transitions used by the dispatcher and the reconciler, outside any worker lease. */
export function createAgentJobsRecoveryRepository(prisma: Database) {
  return {
    pendingDispatches(limit = 100) {
      return prisma.agentJob.findMany({ where: { executorKind: 'SERVER', status: 'QUEUED', dispatchedAt: null, nextDispatchAt: { lte: new Date() } },
        orderBy: { nextDispatchAt: 'asc' }, take: limit, select: { id: true, generation: true } });
    },
    markDispatched(id: string, generation: number, error?: string) {
      return prisma.agentJob.updateMany({ where: { id, generation, status: 'QUEUED' }, data: error
        ? { dispatchError: error.slice(0, 500), dispatchAttempts: { increment: 1 }, nextDispatchAt: new Date(Date.now() + DISPATCH_RETRY_MS) }
        : { dispatchedAt: new Date(), dispatchError: null, dispatchAttempts: { increment: 1 } } });
    },
    /** Queued jobs whose task was sent but never claimed (lost task, cold worker). */
    unclaimed(sentBefore: Date, limit = 100) {
      return prisma.agentJob.findMany({ where: { executorKind: 'SERVER', status: 'QUEUED', dispatchedAt: { lt: sentBefore } }, take: limit,
        select: { id: true, generation: true } });
    },
    redispatch(id: string, generation: number) {
      return prisma.agentJob.updateMany({ where: { id, generation, status: 'QUEUED' },
        data: { generation: { increment: 1 }, dispatchedAt: null, nextDispatchAt: new Date() } });
    },
    staleLeases(limit = 100) {
      return prisma.agentJob.findMany({ where: { status: 'RUNNING', leaseUntil: { lt: new Date() } }, take: limit,
        select: { id: true, generation: true, attempts: true, cancelRequested: true, deadline: true } });
    },
    /** Puts a job whose worker died back in the queue (the lease expired, nobody else owns it). */
    async requeueStale(id: string) {
      return prisma.$transaction(async (tx) => {
        const moved = await tx.agentJob.updateMany({ where: { id, status: 'RUNNING', leaseUntil: { lt: new Date() } }, data: {
          status: 'QUEUED', phase: 'queued', leaseToken: null, leaseUntil: null, generation: { increment: 1 },
          dispatchedAt: null, nextDispatchAt: new Date() } });
        if (moved.count) await appendJobEvent(tx, id, 'status', { status: 'queued', reason: 'worker_lease_expired' });
        return moved.count > 0;
      });
    },
    expiredApprovals(limit = 100) {
      return prisma.agentJob.findMany({ where: { status: 'AWAITING_APPROVAL', approvalExpiresAt: { lt: new Date() } }, take: limit,
        select: { id: true } });
    },
    /** Active jobs past their deadline or cancelled while no worker holds them. */
    stoppedIdle(limit = 100) {
      const now = new Date();
      return prisma.agentJob.findMany({ where: { OR: [
        { status: { in: ['QUEUED', 'AWAITING_APPROVAL'] }, cancelRequested: true },
        { status: 'QUEUED', deadline: { lt: now } },
        { status: 'RUNNING', deadline: { lt: now }, leaseUntil: { lt: now } },
      ] }, take: limit, select: { id: true, cancelRequested: true } });
    },
    terminalWithOpenHolds(limit = 100) {
      return prisma.agentJob.findMany({ where: { status: { in: [...TERMINAL_STATUSES] }, creditHold: { status: 'OPEN' } }, take: limit,
        select: { id: true, creditHoldId: true, spentCredits: true, budgetCredits: true } });
    },
    expiredArtifacts(limit = 200) {
      return prisma.agentJobArtifact.findMany({ where: { expiresAt: { lt: new Date() }, deletedAt: null }, take: limit,
        select: { id: true, storagePath: true } });
    },
    markArtifactDeleted(id: string) {
      return prisma.agentJobArtifact.update({ where: { id }, data: { deletedAt: new Date() } });
    },
  };
}

export type AgentJobsRecoveryRepository = ReturnType<typeof createAgentJobsRecoveryRepository>;
