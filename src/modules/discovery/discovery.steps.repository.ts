import { randomUUID } from 'node:crypto';
import type { Database } from '../../core/prisma.js';
import { toJsonValue } from '../../core/json.js';
import { conflict } from '../../core/errors.js';
const leaseUntil = () => new Date(Date.now() + 90_000);
export function createDiscoveryStepsRepository(prisma: Database) {
  return {
    findStep(id: string) { return prisma.discoveryStep.findUnique({ where: { id }, include: { plan: true, run: true } }); },
    async claimStep(id: string) {
      const token = randomUUID();
      const claim = await prisma.discoveryStep.updateMany({ where: { id, attempts: { lt: 3 }, nextAttemptAt: { lte: new Date() },
        OR: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { lt: new Date() } }] },
        data: { status: 'RUNNING', leaseToken: token, leaseUntil: leaseUntil(), attempts: { increment: 1 } } });
      return claim.count ? token : undefined;
    },
    async renewStep(id: string, token: string) {
      const until = leaseUntil();
      const renewed = await prisma.discoveryStep.updateMany({ where: { id, status: 'RUNNING', leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: until } });
      if (renewed.count) {
        const step = await prisma.discoveryStep.findUnique({ where: { id }, select: { runId: true } });
        if (step?.runId) await prisma.discoveryRun.updateMany({ where: { id: step.runId, leaseToken: token, status: 'RUNNING' }, data: { leaseUntil: until } });
      }
      return renewed;
    },
    finishStep(id: string, token: string, output: unknown, error?: string) {
      return prisma.discoveryStep.updateMany({ where: { id, status: 'RUNNING', leaseToken: token },
        data: { status: error ? 'FAILED' : 'SUCCEEDED', output: toJsonValue(output), error: error ?? null,
          leaseToken: null, leaseUntil: null, finishedAt: new Date() } });
    },
    async beginPlanOperation(planId: string, parentId: string, token: string, key: string, kind: string, input: unknown, cost: number) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${planId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${parentId} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: parentId } });
        if (parent.leaseToken !== token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        const existing = await tx.discoveryStep.findUnique({ where: { planId_key: { planId, key } } });
        if (existing?.status === 'SUCCEEDED' || existing?.status === 'FAILED') return existing;
        const plan = await tx.discoveryPlan.findUniqueOrThrow({ where: { id: planId } });
        if (plan.cancelRequested || plan.deadline < new Date() || !['QUEUED', 'RUNNING'].includes(plan.status)) throw conflict('Research stopped', 'discovery_stopped');
        if (existing) return existing;
        if (plan.spentCredits + cost > plan.budgetCredits) throw conflict('Research budget exhausted', 'discovery_budget_exhausted');
        await tx.discoveryPlan.update({ where: { id: planId }, data: { status: 'RUNNING', phase: kind, spentCredits: { increment: cost } } });
        return tx.discoveryStep.create({ data: { planId, key, kind, input: toJsonValue(input), status: 'RUNNING', costCredits: cost, attempts: 1 } });
      });
    },
    async finishOperation(id: string, output: unknown, worker: { id: string; token: string }, error?: string) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
        if (parent.leaseToken !== worker.token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        return tx.discoveryStep.update({ where: { id }, data: { status: error ? 'FAILED' : 'SUCCEEDED',
          output: toJsonValue(output), error: error ?? null, finishedAt: new Date() } });
      });
    },
    pendingDispatches() {
      return prisma.discoveryDispatch.findMany({ where: { sentAt: null, nextAttemptAt: { lte: new Date() } },
        include: { step: true }, orderBy: { nextAttemptAt: 'asc' }, take: 100 });
    },
    markDispatched(id: string, generation: number, error?: string) {
      return prisma.discoveryDispatch.updateMany({ where: { id, generation }, data: error
        ? { error, attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 30_000) }
        : { sentAt: new Date(), error: null, attempts: { increment: 1 } } });
    },
  };
}
