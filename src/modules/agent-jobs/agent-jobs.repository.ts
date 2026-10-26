import { randomUUID } from 'node:crypto';
import { tooManyRequests } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { Database } from '../../core/prisma.js';
import type { AgentJobStatus } from '../../generated/prisma/index.js';
import type { AgentJobExecutorKind } from '../../generated/prisma/index.js';
import { createCreditsWallet } from '../credits/credits.wallet.js';
import { appendJobEvent, lockJob } from './agent-jobs.event-log.js';
import { assertMetadataOnly } from './agent-jobs.privacy.js';
import { ACTIVE_STATUSES, type AgentJobOrigin } from './agent-jobs.types.js';

export interface NewAgentJob {
  userId: string;
  accountId: string;
  agentId: string;
  agentVersion: number;
  executorKind: AgentJobExecutorKind;
  origin: AgentJobOrigin;
  input: Record<string, unknown>;
  inputHash: string;
  idempotencyKey: string;
  payloadHash: string;
  prices: Record<string, number>;
  budgetCredits: number;
  progressTotal: number;
  deadline: Date;
  expiresAt: Date;
  clientSessionId?: string;
  agentRunId?: string;
  chatSessionId?: string;
  workspaceId: string;
  agentMode?: string;
}

export interface Approval {
  gate: string;
  at: string;
  via: AgentJobOrigin;
  agentMode?: string;
  motivation: string;
  diff: Record<string, unknown>;
}

export interface NewJobArtifact {
  jobId: string;
  name: string;
  role: string;
  storagePath: string;
  contentType: string;
  format: string;
  sizeBytes: number;
  sha256: string;
  downloadable: boolean;
  expiresAt: Date;
}

export function createAgentJobsRepository(prisma: Database) {
  const wallet = createCreditsWallet(prisma);
  return {
    /** Reserves the whole budget, creates the job and its first event atomically. */
    async createJob(job: NewAgentJob, maxActive: number) {
      assertMetadataOnly(job.input, 'input');
      const id = randomUUID();
      const { accountId, ...row } = job;
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(87211401, hashtext(${job.userId}))`;
        const active = await tx.agentJob.count({ where: { userId: job.userId, status: { in: [...ACTIVE_STATUSES] } } });
        if (active >= maxActive) {
          throw tooManyRequests(`At most ${maxActive} agent jobs can run at once`, 'too_many_active_jobs');
        }
        const creditHoldId = await wallet.reserve(tx, accountId, job.budgetCredits, 'agent_job', id);
        const created = await tx.agentJob.create({ data: {
          ...row, id, input: toJsonValue(row.input), prices: toJsonValue(row.prices), creditHoldId, eventSeq: 1,
        } });
        await tx.agentJobEvent.create({ data: { jobId: id, seq: 1, type: 'created',
          data: toJsonValue({ agentId: job.agentId, budgetCredits: job.budgetCredits }) } });
        return created;
      });
    },
    findJob(id: string) {
      return prisma.agentJob.findUnique({ where: { id } });
    },
    findByIdempotencyKey(userId: string, idempotencyKey: string) {
      return prisma.agentJob.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    },
    countActive(userId: string) {
      return prisma.agentJob.count({ where: { userId, status: { in: [...ACTIVE_STATUSES] } } });
    },
    listJobs(workspaceId: string, filter: { statuses?: AgentJobStatus[]; chatSessionId?: string; clientSessionId?: string; limit: number; cursor?: string }) {
      return prisma.agentJob.findMany({
        where: {
          workspaceId,
          ...(filter.statuses ? { status: { in: filter.statuses } } : {}),
          ...(filter.chatSessionId ? { chatSessionId: filter.chatSessionId } : {}),
          ...(filter.clientSessionId ? { clientSessionId: filter.clientSessionId } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
        ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
      });
    },
    listEvents(jobId: string, afterSeq: number, limit: number) {
      return prisma.agentJobEvent.findMany({ where: { jobId, seq: { gt: afterSeq } }, orderBy: { seq: 'asc' }, take: limit });
    },
    findLatestEvent(jobId: string, type: string) {
      return prisma.agentJobEvent.findFirst({ where: { jobId, type }, orderBy: { seq: 'desc' } });
    },
    /** Flags a running job; returns the job as it was so the caller can stop idle jobs directly. */
    async requestCancel(id: string) {
      return prisma.$transaction(async (tx) => {
        await lockJob(tx, id);
        const job = await tx.agentJob.findUniqueOrThrow({ where: { id } });
        if (job.cancelRequested || !ACTIVE_STATUSES.includes(job.status)) return job;
        await tx.agentJob.update({ where: { id }, data: { cancelRequested: true } });
        await appendJobEvent(tx, id, 'cancel_requested');
        return job;
      });
    },
    /** Moves an approved gate back to the queue with a fresh dispatch generation and deadline. */
    async approve(id: string, approval: Approval, deadline: Date,
      review: { reviewerId: string; reviewerRole: string; motivation: string; decision: string; diff: Record<string, unknown> }) {
      return prisma.$transaction(async (tx) => {
        await lockJob(tx, id);
        const job = await tx.agentJob.findUniqueOrThrow({ where: { id } });
        if (job.status !== 'AWAITING_APPROVAL' || job.pendingGate !== approval.gate || job.cancelRequested) return null;
        const approvals = Array.isArray(job.approvals) ? job.approvals : [];
        const updated = await tx.agentJob.update({ where: { id }, data: {
          status: 'QUEUED', phase: 'queued', pendingGate: null, approvalExpiresAt: null,
          approvedGates: { push: approval.gate }, approvals: toJsonValue([...approvals, approval]),
          generation: { increment: 1 }, attempts: 0, dispatchedAt: null, nextDispatchAt: new Date(), deadline,
        } });
        await appendJobEvent(tx, id, 'approved', { gate: approval.gate, via: approval.via });
        const decision = { jobId: id, ...review, diff: toJsonValue(review.diff) };
        await tx.agentJobReview.create({ data: decision });
        await tx.expertDecision.create({ data: decision });
        return updated;
      });
    },
    async recordDecision(input: { jobId: string; reviewerId: string; reviewerRole: string; motivation: string;
      decision: string; diff: Record<string, unknown> }) {
      const data = { ...input, diff: toJsonValue(input.diff) };
      return prisma.$transaction([
        prisma.agentJobReview.create({ data }),
        prisma.expertDecision.create({ data }),
      ]);
    },
    async upsertArtifact(artifact: NewJobArtifact) {
      const data = { ...artifact, sizeBytes: BigInt(artifact.sizeBytes) };
      return prisma.agentJobArtifact.upsert({ where: { jobId_name: { jobId: artifact.jobId, name: artifact.name } }, create: data, update: data });
    },
    listArtifacts(jobId: string) {
      return prisma.agentJobArtifact.findMany({ where: { jobId, deletedAt: null }, orderBy: { name: 'asc' } });
    },
    listReviews(jobId: string) {
      return prisma.agentJobReview.findMany({ where: { jobId }, orderBy: { createdAt: 'asc' } });
    },
    findArtifactByPath(storagePath: string) {
      return prisma.agentJobArtifact.findUnique({ where: { storagePath } });
    },
  };
}

export type AgentJobsRepository = ReturnType<typeof createAgentJobsRepository>;
