import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { createCreditsWallet } from '../credits/credits.wallet.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import { conflict } from '../../core/errors.js';
export const planInclude = { candidates: { orderBy: [{ rank: 'desc' as const }, { key: 'asc' as const }] },
  reviews: { orderBy: { createdAt: 'asc' as const } },
  steps: { orderBy: { createdAt: 'asc' as const } } };
export function createDiscoveryPlansRepository(prisma: Database) {
  const wallet = createCreditsWallet(prisma);
  return {
    findPlan(id: string) { return prisma.discoveryPlan.findUnique({ where: { id }, include: planInclude }); },
    findPlanForUser(id: string, userId: string) { return prisma.discoveryPlan.findFirst({ where: { id, userId }, include: planInclude }); },
    async saveCandidates(planId: string, candidates: DiscoveryCandidate[], worker: { id: string; token: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${planId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
        if (parent.leaseToken !== worker.token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        for (const c of candidates) await tx.discoveryCandidate.upsert({ where: { planId_key: { planId, key: c.key } },
          create: { planId, key: c.key, data: toJsonValue(c), rank: c.rank }, update: { data: toJsonValue(c), rank: c.rank } });
      });
    },
    async finishPlan(id: string, coverage: unknown, error?: string, worker?: { id: string; token: string }, diagnostics?: unknown) {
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
        if (diagnostics) await tx.discoveryStep.upsert({ where: { planId_key: { planId: id, key: 'diagnostics' } },
          create: { planId: id, key: 'diagnostics', kind: 'diagnostics', status: 'SUCCEEDED', input: {}, output: toJsonValue(diagnostics), finishedAt: new Date() },
          update: { output: toJsonValue(diagnostics) } });
        const candidateCount = error ? await tx.discoveryCandidate.count({ where: { planId: id } }) : 0;
        const status = plan.cancelRequested ? 'CANCELLED' : error ? candidateCount ? 'PARTIAL' : 'FAILED' : 'SUCCEEDED';
        return tx.discoveryPlan.update({ where: { id }, data: { status, phase: 'preview', coverage: toJsonValue(coverage),
          error: error ?? null, finishedAt: new Date() } });
      });
    },
    async requestCancel(kind: 'plan' | 'run', id: string, userId: string) {
      // Cancellation is durable; the current lease owner or reconciler closes accounting before terminal state.
      const where = { id, userId, status: { in: ['QUEUED', 'RUNNING'] as Array<'QUEUED' | 'RUNNING'> } };
      return kind === 'plan' ? prisma.discoveryPlan.updateMany({ where: { id, userId, status: { in: ['QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL'] } }, data: { cancelRequested: true } })
        : prisma.discoveryRun.updateMany({ where, data: { cancelRequested: true } });
    },
  };
}
