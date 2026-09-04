import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createDataHubRepository(prisma: Database) {
  return {
    listSources() {
      return prisma.dataSource.findMany({
        where: { enabled: true },
        include: { endpoints: { orderBy: { protocol: 'asc' } } },
        orderBy: [{ trustLevel: 'asc' }, { name: 'asc' }],
      });
    },

    findSourceMatches(query: string, limit: number) {
      return prisma.dataSource.findMany({
        where: {
          enabled: true,
          OR: [
            { name: { contains: query, mode: 'insensitive' } },
            { territory: { contains: query, mode: 'insensitive' } },
            { kind: { contains: query, mode: 'insensitive' } },
            { catalogRecords: {
              some: {
                OR: [
                  { title: { contains: query, mode: 'insensitive' } },
                  { description: { contains: query, mode: 'insensitive' } },
                  { keywords: { has: query.toLowerCase() } },
                ],
              },
            } },
          ],
        },
        include: {
          endpoints: { where: { healthStatus: { not: 'UNAVAILABLE' } }, orderBy: { protocol: 'asc' } },
          catalogRecords: {
            where: {
              OR: [
                { title: { contains: query, mode: 'insensitive' } },
                { description: { contains: query, mode: 'insensitive' } },
                { keywords: { has: query.toLowerCase() } },
              ],
            },
            take: 3,
          },
        },
        take: limit,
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
      creditHoldId: string;
      format: 'GEOJSON' | 'ZIP';
      kind?: 'AOI_EXTRACT' | 'TREES_DETECT';
    }) {
      return prisma.dataJob.create({
        data: {
          userId: input.userId,
          dataSourceEndpointId: input.endpointId,
          catalogRecordId: input.catalogRecordId,
          bbox: input.bbox,
          creditHoldId: input.creditHoldId,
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
        const artifact = await tx.downloadArtifact.create({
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
        await tx.dataJob.update({
          where: { id: input.jobId },
          data: {
            status: 'SUCCEEDED',
            finishedAt: new Date(),
            error: null,
            ...(input.quality !== undefined ? { quality: input.quality } : {}),
          },
        });
        return artifact;
      });
    },

    failJob(id: string, error: string) {
      return prisma.dataJob.update({
        where: { id },
        data: { status: 'FAILED', error, finishedAt: new Date() },
      });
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
        where: { dataSourceId_externalId: { dataSourceId, externalId } },
        create: { dataSourceId, externalId, ...data },
        update: { ...data, harvestedAt: new Date() },
      });
    },
  };
}

export type DataHubRepository = ReturnType<typeof createDataHubRepository>;
