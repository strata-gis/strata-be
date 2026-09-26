import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';
import { sourceQuery, type SourceFilters } from './datahub.search-query.js';
import { asBbox, intersects } from './spatial.js';
import { createHarvestRepository } from './harvest.repository.js';
import { createDiscoveryRecordsRepository } from './discovery-records.repository.js';
import { createCatalogQueryRepository } from './catalog-query.repository.js';

export function createDataHubRepository(prisma: Database) {
  const discoveryRecords = createDiscoveryRecordsRepository(prisma);
  return {
    ...createHarvestRepository(prisma),
    ...createCatalogQueryRepository(prisma),
    listSources() {
      return prisma.dataSource.findMany({
        where: { enabled: true },
        include: { endpoints: { orderBy: { protocol: 'asc' } } },
        orderBy: [{ trustLevel: 'asc' }, { name: 'asc' }],
      });
    },

    async findSourceMatches(query: string, limit: number, filters: SourceFilters = {}) {
      const { where, recordMatch } = sourceQuery(query, filters);
      const membership: Prisma.CatalogRecordWhereInput = filters.scopedEndpointIds?.length ? { OR: [
        { dataSourceEndpointId: { notIn: filters.scopedEndpointIds } },
        { queryMembers: { some: { queryKey: { in: filters.queryKeys ?? [] } } } },
      ] } : {};
      const bbox = asBbox(filters.bbox);
      const spatialMatch: Prisma.CatalogRecordWhereInput = bbox ? { OR: [
        { bbox: { equals: Prisma.DbNull } }, { bbox: { equals: Prisma.JsonNull } },
        { AND: [{ bbox: { path: ['0'], lte: bbox[2] } }, { bbox: { path: ['2'], gte: bbox[0] } },
          { bbox: { path: ['1'], lte: bbox[3] } }, { bbox: { path: ['3'], gte: bbox[1] } }] },
      ] } : {};
      const sources = await prisma.dataSource.findMany({
        where,
        include: {
          endpoints: { where: { healthReason: null, healthStatus: { not: 'UNAVAILABLE' } }, orderBy: { protocol: 'asc' } },
          catalogRecords: { where: { AND: [recordMatch, spatialMatch] }, take: filters.discovery ? 0 : 50,
            orderBy: filters.discovery ? [{ harvestedAt: 'desc' }, { externalId: 'asc' }] : { externalId: 'asc' } },
        },
        orderBy: [{ trustLevel: 'asc' }, { slug: 'asc' }],
        take: filters.discovery ? limit : Math.max(limit, 100),
      });
      const ranked = filters.discovery ? sources : sources.sort((left, right) => {
        const score = (name: string) => name.toLowerCase() === query.toLowerCase() ? 100
          : query.toLowerCase().split(/\s+/u).filter((term) => name.toLowerCase().includes(term)).length;
        return score(right.name) - score(left.name) || left.slug.localeCompare(right.slug);
      });
      const selected = ranked.slice(0, limit);
      if (filters.discovery && !filters.sourcesOnly) {
        const result = [];
        for (const source of selected) {
          const loaded = await discoveryRecords(source.id, { AND: [recordMatch, spatialMatch, membership] });
          result.push({ ...source, catalogRecords: loaded.records, catalogTruncated: loaded.truncated });
        }
        return result;
      }
      return selected.map((source) => ({ ...source, catalogRecords: source.catalogRecords.filter((record) => {
        const extent = asBbox(record.bbox);
        return !bbox || !extent || intersects(bbox, extent);
      }) }));
    },

    findHarvestableEndpoint(id: string) {
      return prisma.dataSourceEndpoint.findFirst({
        where: {
          id,
          dataSource: { enabled: true },
          healthStatus: { not: 'UNAVAILABLE' },
          healthReason: null,
          protocol: { in: ['CSW', 'CKAN', 'STAC', 'WFS', 'WMS'] },
        },
        include: { dataSource: true },
      });
    },

    findEndpoint(id: string) {
      return prisma.dataSourceEndpoint.findFirst({
        where: { id, dataSource: { enabled: true } },
        include: { dataSource: true },
      });
    },

    createJob(input: {
      userId: string;
      endpointId: string;
      catalogRecordId?: string;
      bbox: number[];
      creditHoldId?: string;
      format: 'GEOJSON' | 'ZIP';
      kind?: 'AOI_EXTRACT' | 'TREES_DETECT';
      discoveryRunId?: string;
    }) {
      return prisma.dataJob.create({
        data: {
          userId: input.userId,
          dataSourceEndpointId: input.endpointId,
          catalogRecordId: input.catalogRecordId,
          bbox: input.bbox,
          creditHoldId: input.creditHoldId,
          discoveryRunId: input.discoveryRunId,
          kind: input.kind ?? 'AOI_EXTRACT',
          format: input.format,
        },
      });
    },

    findHttpEndpointBySourceSlug(slug: string) {
      return prisma.dataSourceEndpoint.findFirst({
        where: {
          protocol: 'HTTP',
          dataSource: { enabled: true, slug },
        },
        include: { dataSource: true },
      });
    },

    findEndpointBySourceSlug(slug: string, protocol?: 'WFS' | 'WMS' | 'ATOM' | 'HTTP' | 'CKAN' | 'CSW' | 'STAC' | 'OGC_API_RECORDS') {
      return prisma.dataSourceEndpoint.findFirst({
        where: {
          ...(protocol ? { protocol } : {}),
          dataSource: { enabled: true, slug },
        },
        include: { dataSource: true },
      });
    },

    findJobForUser(id: string, userId: string) {
      return prisma.dataJob.findFirst({
        where: { id, userId },
        include: {
          artifacts: { orderBy: { version: 'desc' }, take: 1 },
          dataSourceEndpoint: { include: { dataSource: true } },
        },
      });
    },

    findJobForProcessing(id: string) {
      return prisma.dataJob.findUnique({
        where: { id },
        include: { dataSourceEndpoint: { include: { dataSource: true } }, catalogRecord: true },
      });
    },

    markJobRunning(id: string) {
      return prisma.dataJob.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'RUNNING', startedAt: new Date(), error: null },
      });
    },

    completeJob(input: {
      jobId: string;
      userId: string;
      storagePath: string;
      sizeBytes: bigint;
      sha256: string;
      expiresAt: Date;
      format: 'GEOJSON' | 'ZIP';
      quality?: Prisma.InputJsonValue;
    }) {
      return prisma.$transaction(async (tx) => {
        // A job cancelled meanwhile stays cancelled and gets no artifact: null.
        const finished = await tx.dataJob.updateMany({
          where: { id: input.jobId, status: 'RUNNING' },
          data: {
            status: 'SUCCEEDED',
            finishedAt: new Date(),
            error: null,
            ...(input.quality !== undefined ? { quality: input.quality } : {}),
          },
        });
        if (finished.count === 0) return null;
        return tx.downloadArtifact.create({
          data: {
            userId: input.userId,
            dataJobId: input.jobId,
            storagePath: input.storagePath,
            sizeBytes: input.sizeBytes,
            sha256: input.sha256,
            expiresAt: input.expiresAt,
            format: input.format,
          },
        });
      });
    },

    failJob(id: string, error: string) {
      return prisma.dataJob.updateMany({
        where: { id, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { status: 'FAILED', error, finishedAt: new Date() },
      });
    },

    cancelJob(id: string, userId: string) {
      return prisma.dataJob.updateMany({
        where: { id, userId, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { status: 'CANCELLED', error: 'Cancelled by the user', finishedAt: new Date() },
      });
    },

    findJobStatus(id: string) {
      return prisma.dataJob.findUnique({ where: { id }, select: { status: true } });
    },

    listArtifacts(userId: string, limit: number) {
      return prisma.downloadArtifact.findMany({
        where: { userId },
        include: { dataJob: { select: { catalogRecordId: true, dataSourceEndpointId: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    },

    findArtifactByPath(path: string) {
      return prisma.downloadArtifact.findUnique({ where: { storagePath: path } });
    },

    upsertCatalogRecord(input: {
      dataSourceId: string;
      dataSourceEndpointId: string;
      externalId: string;
      title: string;
      description?: string;
      keywords?: string[];
      format?: string;
      serviceUri?: string;
      downloadUrl?: string;
      bbox?: number[];
      metadata?: Prisma.InputJsonValue;
      expiresAt?: Date;
    }) {
      const { dataSourceId, externalId, ...data } = input;
      return prisma.catalogRecord.upsert({
        where: { identityKey: createHash('sha256').update(`${dataSourceId}|${input.dataSourceEndpointId}|${externalId}`).digest('hex') },
        create: { dataSourceId, externalId, ...data },
        update: { ...data, harvestedAt: new Date() },
      });
    },
  };
}

export type DataHubRepository = ReturnType<typeof createDataHubRepository>;
