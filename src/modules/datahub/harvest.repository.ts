import type { Database } from '../../core/prisma.js';
export function createHarvestRepository(prisma: Database) {
  return {
    refreshHarvestRecords(id: string) {
      return prisma.catalogRecord.updateMany({ where: { dataSourceEndpointId: id },
        data: { expiresAt: new Date(Date.now() + 86_400_000) } });
    },
    findHarvest(id: string) { return prisma.catalogHarvest.findUnique({ where: { endpointId: id } }); },
    async claimHarvest(id: string) {
      await prisma.catalogHarvest.upsert({ where: { endpointId: id }, create: { endpointId: id }, update: {} });
      return prisma.catalogHarvest.updateMany({ where: { endpointId: id,
        AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
          { OR: [{ expiresAt: null }, { expiresAt: { lt: new Date() } }] }] },
        data: { status: 'RUNNING', leaseUntil: new Date(Date.now() + 15 * 60_000), error: null } });
    },
    finishHarvest(id: string, input: { status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
      recordCount: number; pageCount: number; etag?: string; lastModified?: string; error?: string }) {
      return prisma.catalogHarvest.update({ where: { endpointId: id }, data: { ...input,
        leaseUntil: null, expiresAt: new Date(Date.now() + (input.status === 'SUCCEEDED' ? 86_400_000 : 300_000)) } });
    },
  };
}
