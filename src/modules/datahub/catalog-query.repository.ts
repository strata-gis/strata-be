import { createHash } from 'node:crypto';
import type { Database } from '../../core/prisma.js';
import { Prisma } from '../../generated/prisma/index.js';
import { toJsonValue } from '../../core/json.js';
import { conflict } from '../../core/errors.js';
import type { HarvestedRecord } from './connectors/catalog.types.js';
import { object } from './connectors/catalog.types.js';
import type { CatalogPageRequest, CatalogQueryInput } from './catalog-query.types.js';
const lease = () => new Date(Date.now() + 120_000);

export function createCatalogQueryRepository(prisma: Database) {
  return {
    async claimCatalogQuery(key: string, input: CatalogQueryInput, first: CatalogPageRequest, token: string) {
      await prisma.catalogQuery.upsert({ where: { key }, create: { key, userId: input.userId, workspaceId: input.workspaceId,
        endpointId: input.endpointId, input: toJsonValue(input), nextRequest: toJsonValue(first) }, update: {} });
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT key FROM catalog_queries WHERE key = ${key} FOR UPDATE`;
        const state = await tx.catalogQuery.findUniqueOrThrow({ where: { key } });
        if ((state.leaseUntil && state.leaseUntil > new Date()) || (state.expiresAt && state.expiresAt > new Date())) return { acquired: false, state };
        const restart = state.status === 'SUCCEEDED';
        if (restart) await tx.catalogQueryRecord.deleteMany({ where: { queryKey: key } });
        const claimed = await tx.catalogQuery.update({ where: { key }, data: { status: 'RUNNING', leaseToken: token,
          leaseUntil: lease(), expiresAt: null, error: null, attempts: { increment: 1 },
          ...(restart ? { nextRequest: toJsonValue(first), recordCount: 0, pageCount: 0 } : {}) } });
        return { acquired: true, state: claimed };
      });
    },
    findCatalogQuery(key: string) { return prisma.catalogQuery.findUnique({ where: { key } }); },
    renewCatalogQuery(key: string, token: string) {
      return prisma.catalogQuery.updateMany({ where: { key, leaseToken: token, leaseUntil: { gt: new Date() } }, data: { leaseUntil: lease() } });
    },
    async prepareCatalogQuery(key: string, token: string, request: CatalogPageRequest | null,
      collections: Array<{ id: string; title?: string; license?: string }>) {
      const state = await prisma.catalogQuery.findUniqueOrThrow({ where: { key } });
      const updated = await prisma.catalogQuery.updateMany({ where: { key, leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { nextRequest: request ? toJsonValue(request) : Prisma.DbNull,
          input: toJsonValue({ ...object(state.input), resolvedCollections: collections }), leaseUntil: lease() } });
      if (!updated.count) throw conflict('Catalog query lease lost', 'datahub_query_lease_lost');
    },
    async checkpointCatalogQuery(key: string, token: string, input: {
      sourceId: string; endpointId: string; records: HarvestedRecord[]; next?: CatalogPageRequest;
    }) {
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT key FROM catalog_queries WHERE key = ${key} FOR UPDATE`;
        const state = await tx.catalogQuery.findUniqueOrThrow({ where: { key } });
        if (state.leaseToken !== token || !state.leaseUntil || state.leaseUntil < new Date()) throw conflict('Catalog query lease lost', 'datahub_query_lease_lost');
        for (const record of input.records) {
          const identityKey = createHash('sha256').update(`${input.sourceId}|${input.endpointId}|${record.externalId}`).digest('hex');
          const fields = { title: record.title, description: record.description, keywords: record.keywords, format: record.format,
            serviceUri: record.serviceUri, downloadUrl: record.downloadUrl, bbox: record.bbox ? toJsonValue(record.bbox) : Prisma.DbNull,
            metadata: toJsonValue(record), harvestedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) };
          const saved = await tx.catalogRecord.upsert({ where: { identityKey },
            create: { identityKey, dataSourceId: input.sourceId, dataSourceEndpointId: input.endpointId, externalId: record.externalId, ...fields }, update: fields });
          await tx.catalogQueryRecord.upsert({ where: { queryKey_recordId: { queryKey: key, recordId: saved.id } },
            create: { queryKey: key, recordId: saved.id }, update: {} });
        }
        return tx.catalogQuery.update({ where: { key }, data: { nextRequest: input.next ? toJsonValue(input.next) : Prisma.DbNull,
          leaseUntil: lease(), pageCount: { increment: 1 }, recordCount: await tx.catalogQueryRecord.count({ where: { queryKey: key } }) } });
      }, { timeout: 30_000 });
    },
    async finishCatalogQuery(key: string, token: string, status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED', error?: string) {
      const state = await prisma.catalogQuery.findUniqueOrThrow({ where: { key } });
      const delay = status === 'SUCCEEDED' ? 86_400_000 : status === 'PARTIAL' ? 300_000 : Math.min(21_600_000, 300_000 * 2 ** Math.min(7, state.attempts - 1));
      const updated = await prisma.catalogQuery.updateMany({ where: { key, leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { status, expiresAt: new Date(Date.now() + delay), leaseUntil: null, leaseToken: null, error: error ?? null,
          ...(status === 'SUCCEEDED' ? { attempts: 0 } : {}) } });
      if (!updated.count) throw conflict('Catalog query lease lost', 'datahub_query_lease_lost');
      return prisma.catalogQuery.findUniqueOrThrow({ where: { key } });
    },
  };
}
