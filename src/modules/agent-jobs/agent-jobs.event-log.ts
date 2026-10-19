import { toJsonValue } from '../../core/json.js';
import type { Prisma } from '../../generated/prisma/index.js';
import { assertMetadataOnly } from './agent-jobs.privacy.js';

export type AgentJobEventType =
  | 'created' | 'status' | 'progress' | 'approval_required' | 'approved' | 'rejected'
  | 'artifact' | 'warning' | 'cancel_requested' | 'terminal';

/** Appends a sequenced, metadata-only event; the sequence comes from the job row in the same transaction. */
export async function appendJobEvent(
  tx: Prisma.TransactionClient,
  jobId: string,
  type: AgentJobEventType,
  data: Record<string, unknown> = {},
): Promise<number> {
  assertMetadataOnly(data, 'event');
  const { eventSeq } = await tx.agentJob.update({ where: { id: jobId }, data: { eventSeq: { increment: 1 } }, select: { eventSeq: true } });
  await tx.agentJobEvent.create({ data: { jobId, seq: eventSeq, type, data: toJsonValue(data) } });
  return eventSeq;
}

export async function lockJob(tx: Prisma.TransactionClient, jobId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM agent_jobs WHERE id = ${jobId} FOR UPDATE`;
}
