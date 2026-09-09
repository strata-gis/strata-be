import type { Database } from '../../core/prisma.js';
export function createDiscoveryRecoveryRepository(prisma: Database) {
  return {
    recoverySteps() {
      return prisma.discoveryStep.findMany({ where: { kind: { in: ['search', 'execute'] }, OR: [
        { plan: { status: { in: ['QUEUED', 'RUNNING'] } } }, { run: { status: { in: ['QUEUED', 'RUNNING'] } } },
      ] }, include: { plan: true, run: true, dispatch: true }, orderBy: { updatedAt: 'asc' }, take: 100 });
    },
    stopExpiredStep(id: string, cancelled: boolean) {
      return prisma.discoveryStep.updateMany({ where: { id, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
        data: { status: cancelled ? 'CANCELLED' : 'FAILED', leaseToken: null, leaseUntil: null, finishedAt: new Date(),
          error: cancelled ? 'Cancelled' : 'Worker attempts or deadline exhausted' } });
    },
    async redispatchExpiredStep(id: string) {
      return prisma.$transaction(async (tx) => {
        const step = await tx.discoveryStep.updateMany({ where: { id, status: { in: ['QUEUED', 'RUNNING'] },
          OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
          data: { status: 'QUEUED', leaseToken: null, leaseUntil: null } });
        if (!step.count) return;
        const current = await tx.discoveryStep.findUniqueOrThrow({ where: { id } });
        await tx.discoveryDispatch.update({ where: { stepId: id }, data: { generation: { increment: 1 }, sentAt: null,
          nextAttemptAt: new Date(Date.now() + Math.min(60_000, 1000 * 2 ** current.attempts)) } });
      });
    },
  };
}
