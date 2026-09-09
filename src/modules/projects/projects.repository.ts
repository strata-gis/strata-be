import type { Prisma, ProjectSaveMode } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

const withCurrentVersion = { currentVersion: true } satisfies Prisma.ProjectInclude;
type Transaction = Prisma.TransactionClient;

async function lockAccount(tx: Transaction, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM accounts WHERE "userId" = ${userId} FOR UPDATE`;
}

async function lockProject(tx: Transaction, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`;
}

export function createProjectsRepository(prisma: Database) {
  async function pendingBytes(tx: Transaction, ownerId: string): Promise<bigint> {
    const result = await tx.projectVersion.aggregate({
      where: {
        uploadState: 'PENDING',
        deletionRequestedAt: null,
        project: { ownerId, deletionRequestedAt: null },
      },
      _sum: { sizeBytes: true },
    });
    return result._sum.sizeBytes ?? 0n;
  }

  return {
    createProject(input: { ownerId: string; workspaceId?: string | null; name: string; fingerprint?: string | null }) {
      return prisma.project.create({
        data: {
          ownerId: input.ownerId,
          workspaceId: input.workspaceId ?? null,
          name: input.name,
          fingerprint: input.fingerprint ?? null,
        },
        include: withCurrentVersion,
      });
    },

    listProjects(ownerId: string) {
      return prisma.project.findMany({
        where: { ownerId, deletionRequestedAt: null },
        orderBy: { updatedAt: 'desc' },
        include: withCurrentVersion,
      });
    },

    findOwnedProject(ownerId: string, id: string) {
      return prisma.project.findFirst({
        where: { id, ownerId, deletionRequestedAt: null },
        include: withCurrentVersion,
      });
    },

    findAccountByUserId(userId: string) {
      return prisma.account.findUnique({
        where: { userId },
        select: { id: true, tier: true, storageUsedBytes: true },
      });
    },

    findPlan(tier: Prisma.PlanWhereUniqueInput['tier']) {
      return prisma.plan.findUnique({
        where: { tier },
        select: { storageQuotaMiB: true, maxVersionsRetained: true },
      });
    },

    reservePendingVersion(input: {
      ownerId: string;
      projectId: string;
      quotaBytes: bigint;
      sizeBytes: number;
      contentHash: string;
      mode: ProjectSaveMode;
      bundledLayers?: Prisma.InputJsonValue;
      expiresAt: Date;
    }) {
      return prisma.$transaction(async (tx) => {
        await lockAccount(tx, input.ownerId);
        await lockProject(tx, input.projectId);
        const account = await tx.account.findUnique({ where: { userId: input.ownerId } });
        const project = await tx.project.findFirst({
          where: { id: input.projectId, ownerId: input.ownerId, deletionRequestedAt: null },
        });
        if (!account || !project) return { status: 'not_found' as const };
        const reserved = await pendingBytes(tx, input.ownerId);
        if (account.storageUsedBytes + reserved + BigInt(input.sizeBytes) > input.quotaBytes) {
          return { status: 'quota_exceeded' as const };
        }
        const top = await tx.projectVersion.findFirst({
          where: { projectId: input.projectId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const version = (top?.version ?? 0) + 1;
        const row = await tx.projectVersion.create({
          data: {
            projectId: input.projectId,
            version,
            objectKey: `projects/${input.ownerId}/${input.projectId}/v${version}.qgz`,
            sizeBytes: BigInt(input.sizeBytes),
            contentHash: input.contentHash,
            mode: input.mode,
            uploadState: 'PENDING',
            bundledLayers: input.bundledLayers,
            savedById: input.ownerId,
            expiresAt: input.expiresAt,
          },
        });
        return { status: 'created' as const, version: row };
      });
    },

    findVersion(projectId: string, versionId: string) {
      return prisma.projectVersion.findFirst({
        where: { id: versionId, projectId, deletionRequestedAt: null },
      });
    },

    listVersions(projectId: string) {
      return prisma.projectVersion.findMany({
        where: { projectId, deletionRequestedAt: null },
        orderBy: { version: 'desc' },
      });
    },

    commitVersion(input: {
      projectId: string;
      versionId: string;
      ownerUserId: string;
      quotaBytes: bigint;
      expectedSizeBytes: bigint;
    }) {
      return prisma.$transaction(async (tx) => {
        await lockAccount(tx, input.ownerUserId);
        await lockProject(tx, input.projectId);
        const version = await tx.projectVersion.findFirst({
          where: { id: input.versionId, projectId: input.projectId, deletionRequestedAt: null },
        });
        if (!version) return { status: 'not_found' as const };
        if (version.uploadState === 'COMMITTED') return { status: 'committed' as const, version };
        if (version.uploadState !== 'PENDING') return { status: 'unavailable' as const };
        if (version.sizeBytes !== input.expectedSizeBytes) return { status: 'size_changed' as const };

        const account = await tx.account.findUnique({ where: { userId: input.ownerUserId } });
        if (!account) return { status: 'not_found' as const };
        const reserved = await pendingBytes(tx, input.ownerUserId);
        if (account.storageUsedBytes + reserved > input.quotaBytes) {
          return { status: 'quota_exceeded' as const };
        }
        const transitioned = await tx.projectVersion.updateMany({
          where: { id: input.versionId, projectId: input.projectId, uploadState: 'PENDING' },
          data: { uploadState: 'COMMITTED', committedAt: new Date() },
        });
        if (transitioned.count !== 1) return { status: 'retry' as const };

        const project = await tx.project.findUnique({
          where: { id: input.projectId },
          include: { currentVersion: { select: { version: true } } },
        });
        if (!project?.currentVersion || project.currentVersion.version < version.version) {
          await tx.project.update({
            where: { id: input.projectId },
            data: { currentVersionId: input.versionId },
          });
        }
        await tx.account.update({
          where: { userId: input.ownerUserId },
          data: { storageUsedBytes: { increment: version.sizeBytes } },
        });
        const committed = await tx.projectVersion.findUniqueOrThrow({ where: { id: input.versionId } });
        return { status: 'committed' as const, version: committed };
      });
    },

    async markRetentionCandidates(projectId: string, keep: number) {
      if (keep <= 0) return;
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const committed = await tx.projectVersion.findMany({
          where: { projectId, uploadState: 'COMMITTED', deletionRequestedAt: null },
          orderBy: { version: 'desc' },
          select: { id: true },
        });
        const staleIds = committed.slice(keep).map(({ id }) => id);
        if (staleIds.length) {
          await tx.projectVersion.updateMany({
            where: { id: { in: staleIds } },
            data: { deletionRequestedAt: new Date() },
          });
        }
      });
    },

    requestProjectDeletion(ownerId: string, id: string) {
      return prisma.$transaction(async (tx) => {
        await lockProject(tx, id);
        const project = await tx.project.findFirst({
          where: { id, ownerId, deletionRequestedAt: null },
        });
        if (!project) return false;
        const now = new Date();
        await tx.project.update({
          where: { id },
          data: { deletionRequestedAt: now, currentVersionId: null },
        });
        await tx.projectVersion.updateMany({
          where: { projectId: id, deletionRequestedAt: null },
          data: { deletionRequestedAt: now },
        });
        return true;
      });
    },

    expiredPendingVersions(take = 100) {
      return prisma.projectVersion.findMany({
        where: {
          uploadState: 'PENDING',
          expiresAt: { lt: new Date() },
          deletionRequestedAt: null,
        },
        orderBy: { expiresAt: 'asc' },
        take,
      });
    },

    expireVersion(id: string) {
      return prisma.projectVersion.updateMany({
        where: { id, uploadState: 'PENDING', deletionRequestedAt: null },
        data: { uploadState: 'EXPIRED', deletionRequestedAt: new Date() },
      });
    },

    deletionCandidates(take = 100) {
      return prisma.projectVersion.findMany({
        where: { deletionRequestedAt: { not: null } },
        orderBy: { deletionRequestedAt: 'asc' },
        include: { project: { select: { ownerId: true, deletionRequestedAt: true } } },
        take,
      });
    },

    finalizeVersionDeletion(input: {
      versionId: string;
      projectId: string;
      ownerId: string;
      committedBytes: bigint;
    }) {
      return prisma.$transaction(async (tx) => {
        await lockAccount(tx, input.ownerId);
        await lockProject(tx, input.projectId);
        const removed = await tx.projectVersion.deleteMany({
          where: { id: input.versionId, projectId: input.projectId, deletionRequestedAt: { not: null } },
        });
        if (!removed.count) return false;
        if (input.committedBytes > 0n) {
          await tx.account.update({
            where: { userId: input.ownerId },
            data: { storageUsedBytes: { decrement: input.committedBytes } },
          });
        }
        const remaining = await tx.projectVersion.count({ where: { projectId: input.projectId } });
        if (!remaining) {
          await tx.project.deleteMany({
            where: { id: input.projectId, deletionRequestedAt: { not: null } },
          });
        }
        return true;
      });
    },
  };
}

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
