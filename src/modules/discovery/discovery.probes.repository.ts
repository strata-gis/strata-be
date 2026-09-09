import type { Database } from '../../core/prisma.js';
import { conflict } from '../../core/errors.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { DISTRIBUTION_PROBE_LIMIT, PLAN_PROBE_LIMIT } from './discovery.content.js';

export function createDiscoveryProbesRepository(prisma: Database) {
  return {
    async reserveProbeBytes(planId: string, key: string, bytes: number, worker: { id: string; token: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM discovery_plans WHERE id = ${planId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM discovery_steps WHERE id = ${worker.id} FOR UPDATE`;
        const parent = await tx.discoveryStep.findUniqueOrThrow({ where: { id: worker.id } });
        const plan = await tx.discoveryPlan.findUniqueOrThrow({ where: { id: planId } });
        if (parent.leaseToken !== worker.token || !parent.leaseUntil || parent.leaseUntil < new Date()) throw conflict('Worker lease lost', 'discovery_lease_lost');
        if (plan.cancelRequested || plan.deadline < new Date()) throw conflict('Research stopped', 'discovery_stopped');
        const reservations = await tx.discoveryStep.findMany({ where: { planId, kind: 'probe_budget' } });
        const used = reservations.reduce((sum, row) => sum + Number(object(row.input).bytesReserved ?? 0), 0);
        const own = reservations.find((row) => row.key === `probe:${key}`);
        const total = Number(object(own?.input).bytesReserved ?? 0) + bytes;
        if (!Number.isSafeInteger(bytes) || bytes < 1 || used + bytes > PLAN_PROBE_LIMIT || total > DISTRIBUTION_PROBE_LIMIT) return false;
        await tx.discoveryStep.upsert({ where: { planId_key: { planId, key: `probe:${key}` } },
          create: { planId, key: `probe:${key}`, kind: 'probe_budget', input: { bytesReserved: total }, status: 'SUCCEEDED', finishedAt: new Date() },
          update: { input: { bytesReserved: total } } });
        return true;
      });
    },
  };
}
