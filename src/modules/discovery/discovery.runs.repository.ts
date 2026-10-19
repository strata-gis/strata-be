import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { conflict } from '../../core/errors.js';
import { createCreditsWallet } from '../credits/credits.wallet.js';

export function createDiscoveryRunsRepository(prisma: Database) {
  const wallet = createCreditsWallet(prisma);
  return {
    updateRunProgress(id: string, token: string, metadata: unknown) {
      return prisma.discoveryRun.updateMany({ where: { id, leaseToken: token, status: 'RUNNING' }, data: { metadata: toJsonValue(metadata) } });
    },
    async beginRunOperation(runId: string, parentId: string, token: string, key: string, kind: string, input: unknown) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_runs WHERE id = ${runId} FOR UPDATE`;
        const run = await tx.discoveryRun.findUniqueOrThrow({ where: { id: runId } });
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${parentId} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: parentId } });
        if (parent.leaseToken !== token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        if (run.cancelRequested || (run.deadline && run.deadline < new Date()) || !['QUEUED', 'RUNNING'].includes(run.status)) throw conflict('Acquisition stopped', 'discovery_stopped');
        await tx.discoveryRun.update({ where: { id: runId }, data: { status: 'RUNNING', phase: kind, leaseToken: token,
          leaseUntil: parent.leaseUntil, attempts: parent.attempts, startedAt: run.startedAt ?? new Date() } });
        return tx.discoveryStep.upsert({ where: { runId_key: { runId, key } }, update: {},
          create: { runId, key, kind, input: toJsonValue(input), status: 'RUNNING', attempts: 1 } });
      });
    },
    async finishAcquisition(id: string, output: unknown, credits: number, worker: { id: string; token: string }, error?: string) {
      return prisma.$transaction(async (tx) => {
        const step = await tx.discoveryStep.findUniqueOrThrow({ where: { id } });
        await tx.$queryRaw`SELECT id FROM discovery_runs WHERE id = ${step.runId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
        if (parent.leaseToken !== worker.token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        const current = await tx.discoveryStep.findUniqueOrThrow({ where: { id } });
        if (['SUCCEEDED', 'FAILED'].includes(current.status)) return current;
        const updated = await tx.discoveryRun.updateMany({ where: { id: step.runId!, spentCredits: { lte: (await tx.discoveryRun.findUniqueOrThrow({ where: { id: step.runId! } })).budgetCredits - credits } },
          data: { spentCredits: { increment: credits } } });
        if (!updated.count) throw new Error('Acquisition budget exceeded');
        return tx.discoveryStep.update({ where: { id }, data: { status: error ? 'FAILED' : 'SUCCEEDED',
          costCredits: credits, output: toJsonValue(output), error: error ?? null, finishedAt: new Date() } });
      });
    },
    async publishSelectedRun(id: string, input: { metadata: unknown; status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED';
      storagePath?: string; sha256?: string; sizeBytes?: number; expiresAt?: Date; error?: string }, worker?: { id: string; token: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_runs WHERE id = ${id} FOR UPDATE`;
        const run = await tx.discoveryRun.findUniqueOrThrow({ where: { id } });
        if (!['QUEUED', 'RUNNING'].includes(run.status)) return run;
        if (worker) {
          await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
          const step = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
          if (step.leaseToken !== worker.token || !step.leaseUntil || step.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        }
        await wallet.settle(tx, run.creditHoldId, run.spentCredits);
        const status = run.cancelRequested ? 'CANCELLED' : input.status;
        const deliver = status === 'SUCCEEDED' || status === 'PARTIAL';
        return tx.discoveryRun.update({ where: { id }, data: { status, phase: 'complete', metadata: toJsonValue(input.metadata),
          storagePath: deliver ? input.storagePath : null, sha256: deliver ? input.sha256 : null,
          sizeBytes: deliver && input.sizeBytes !== undefined ? BigInt(input.sizeBytes) : null,
          expiresAt: deliver ? input.expiresAt : null, error: input.error ?? null,
          finishedAt: new Date(), leaseToken: null, leaseUntil: null } });
      });
    },
    registerObject(input: { path: string; runId: string; kind: string; sha256: string; sizeBytes: number; expiresAt: Date }) {
      return prisma.discoveryObject.upsert({ where: { path: input.path }, create: { ...input, sizeBytes: BigInt(input.sizeBytes) }, update: {} });
    },
    listObjects(runId: string, kind?: string) { return prisma.discoveryObject.findMany({ where: { runId, kind, deletedAt: null } }); },
    expiredObjects() { return prisma.discoveryObject.findMany({ where: { expiresAt: { lt: new Date() }, deletedAt: null }, take: 100 }); },
    markObjectDeleted(path: string) { return prisma.discoveryObject.update({ where: { path }, data: { deletedAt: new Date() } }); },
  };
}
