import type { Database } from '../../core/prisma.js';
export function createHarvestRepository(prisma: Database) {
  return {
    refreshHarvestRecords(id: string) {
      return prisma.catalogRecord.updateMany({ where: { dataSourceEndpointId: id },
        data: { expiresAt: new Date(Date.now() + 86_400_000) } });
    },
    findHarvest(id: string) { return prisma.catalogHarvest.findUnique({ where: { endpointId: id } }); },
    async claimHarvest(id: string, token: string) {
      await prisma.catalogHarvest.upsert({ where: { endpointId: id }, create: { endpointId: id }, update: {} });
      return prisma.catalogHarvest.updateMany({ where: { endpointId: id,
        AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
          { OR: [{ expiresAt: null }, { expiresAt: { lt: new Date() } }] }] },
        data: { status: 'RUNNING', leaseToken: token, leaseUntil: new Date(Date.now() + 15 * 60_000), error: null } });
    },
    checkpointHarvest(id: string, token: string, input: { nextUrl: string | null; pageCount: number; recordCount: number }) {
      return prisma.catalogHarvest.updateMany({ where: { endpointId: id, leaseToken: token, status: 'RUNNING' },
        data: { ...input, leaseUntil: new Date(Date.now() + 15 * 60_000) } });
    },
    finishHarvest(id: string, input: { status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
      token: string; nextUrl?: string | null; recordCount: number; pageCount: number; etag?: string; lastModified?: string; error?: string }) {
      const { token, ...data } = input;
      return prisma.catalogHarvest.updateMany({ where: { endpointId: id, leaseToken: token, status: 'RUNNING' }, data: { ...data,
        leaseUntil: null, leaseToken: null, expiresAt: new Date(Date.now() + (input.status === 'SUCCEEDED' ? 86_400_000 : 300_000)) } });
    },
  };
}
