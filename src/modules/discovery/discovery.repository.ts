import { createDiscoveryProbesRepository } from './discovery.probes.repository.js';
import { createDiscoveryReviewsRepository } from './discovery.reviews.repository.js';
import { createDiscoveryRecoveryRepository } from './discovery.recovery.repository.js';
import { createDiscoveryRunsRepository } from './discovery.runs.repository.js';
import { createDiscoveryRequestsRepository } from './discovery.requests.repository.js';
import { createDiscoveryPlansRepository } from './discovery.plans.repository.js';
import { createDiscoveryStepsRepository } from './discovery.steps.repository.js';
import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createDiscoveryRepository(prisma: Database) {
  return {
    ...createDiscoveryProbesRepository(prisma),
    ...createDiscoveryRequestsRepository(prisma),
    ...createDiscoveryReviewsRepository(prisma),
    ...createDiscoveryRecoveryRepository(prisma),
    ...createDiscoveryRunsRepository(prisma),
    ...createDiscoveryPlansRepository(prisma),
    ...createDiscoveryStepsRepository(prisma),
    createRun(input: {
      userId: string;
      brief: Prisma.InputJsonValue;
      metadata?: Prisma.InputJsonValue;
      creditHoldId: string;
    }) {
      return prisma.discoveryRun.create({
        data: {
          userId: input.userId,
          brief: input.brief,
          metadata: input.metadata,
          creditHoldId: input.creditHoldId,
        },
      });
    },

    findRunForUser(id: string, userId: string) {
      return prisma.discoveryRun.findFirst({
        where: { id, userId },
        include: {
          childJobs: {
            include: {
              catalogRecord: true,
              artifacts: { orderBy: { version: 'desc' }, take: 1 },
              dataSourceEndpoint: { include: { dataSource: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
    },

    findRunForProcessing(id: string) {
      return prisma.discoveryRun.findUnique({
        where: { id },
        include: {
          childJobs: {
            include: {
              catalogRecord: true,
              artifacts: { orderBy: { version: 'desc' }, take: 1 },
              dataSourceEndpoint: { include: { dataSource: true } },
            },
          },
        },
      });
    },

    markRunning(id: string) {
      return prisma.discoveryRun.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'RUNNING', startedAt: new Date(), error: null },
      });
    },

    closePlanning(id: string, expectedJobs: number) {
      return prisma.discoveryRun.update({ where: { id }, data: { planningComplete: true, expectedJobs, phase: 'extracting' } });
    },

    claimPackaging(id: string) {
      return prisma.discoveryRun.updateMany({
        where: { id, status: 'RUNNING', phase: 'extracting', planningComplete: true, childJobs: { none: { status: { in: ['QUEUED', 'RUNNING'] } } } },
        data: { phase: 'packaging' },
      });
    },

    completeRun(input: {
      id: string;
      storagePath: string;
      sizeBytes: bigint;
      sha256: string;
      expiresAt: Date;
      metadata?: Prisma.InputJsonValue;
    }) {
      return prisma.discoveryRun.update({
        where: { id: input.id },
        data: {
          status: 'SUCCEEDED',
          storagePath: input.storagePath,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          expiresAt: input.expiresAt,
          finishedAt: new Date(),
          error: null,
          ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
        },
      });
    },

    failRun(id: string, error: string) {
      return prisma.discoveryRun.update({
        where: { id },
        data: { status: 'FAILED', error, finishedAt: new Date() },
      });
    },

    findByStoragePath(path: string) {
      return prisma.discoveryRun.findFirst({
        where: { storagePath: path },
      });
    },
  };
}

export type DiscoveryRepository = ReturnType<typeof createDiscoveryRepository>;
