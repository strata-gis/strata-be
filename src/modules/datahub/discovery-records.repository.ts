import type { Database } from '../../core/prisma.js';
import type { Prisma } from '../../generated/prisma/index.js';

export function createDiscoveryRecordsRepository(prisma: Database) {
  return async (sourceId: string, match: Prisma.CatalogRecordWhereInput) => {
    const records: Awaited<ReturnType<typeof prisma.catalogRecord.findMany>> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const batch = await prisma.catalogRecord.findMany({ where: { AND: [{ dataSourceId: sourceId }, match] },
        take: 500, orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      records.push(...batch);
      if (batch.length < 500) return { records, truncated: false };
      cursor = batch.at(-1)!.id;
    }
    const more = await prisma.catalogRecord.count({ where: { AND: [{ dataSourceId: sourceId, id: { gt: cursor } }, match] } });
    return { records, truncated: more > 0 };
  };
}
