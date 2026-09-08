import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { discoveryWallet } from './discovery.wallet.repository.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import { conflict } from '../../core/errors.js';
export const planInclude = { candidates: { orderBy: [{ rank: 'desc' as const }, { key: 'asc' as const }] },
  steps: { orderBy: { createdAt: 'asc' as const } } };
export function createDiscoveryPlansRepository(prisma: Database) {
  const wallet = discoveryWallet(prisma);
  return {
    findPlan(id: string) { return prisma.discoveryPlan.findUnique({ where: { id }, include: planInclude }); },
    findPlanForUser(id: string, userId: string) { return prisma.discoveryPlan.findFirst({ where: { id, userId }, include: planInclude }); },
    async saveCandidates(planId: string, candidates: DiscoveryCandidate[]) {
      return prisma.$transaction(async (tx) => {
        for (const c of candidates) await tx.discoveryCandidate.upsert({ where: { planId_key: { planId, key: c.key } },
          create: { planId, key: c.key, data: toJsonValue(c), rank: c.rank }, update: { data: toJsonValue(c), rank: c.rank } });
      });
    },
    async finishPlan(id: string, coverage: unknown, error?: string, worker?: { id: string; token: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${id} FOR UPDATE`;
        const plan = await tx.discoveryPlan.findUniqueOrThrow({ where: { id } });
        if (!['QUEUED', 'RUNNING'].includes(plan.status)) return plan;
        if (worker) {
          await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
          const step = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
          if (step.leaseToken !== worker.token || !step.leaseUntil || step.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        }
        await wallet.settle(tx, plan.creditHoldId, plan.spentCredits);
        const status = plan.cancelRequested ? 'CANCELLED' : error ? 'FAILED' : 'SUCCEEDED';
        return tx.discoveryPlan.update({ where: { id }, data: { status, phase: 'preview', coverage: toJsonValue(coverage),
          error: error ?? null, finishedAt: new Date() } });
      });
    },
    async requestCancel(kind: 'plan' | 'run', id: string, userId: string) {
      // Cancellation is durable; the current lease owner or reconciler closes accounting before terminal state.
      const where = { id, userId, status: { in: ['QUEUED', 'RUNNING'] as Array<'QUEUED' | 'RUNNING'> } };
      return kind === 'plan' ? prisma.discoveryPlan.updateMany({ where, data: { cancelRequested: true } })
        : prisma.discoveryRun.updateMany({ where, data: { cancelRequested: true } });
    },
  };
}
