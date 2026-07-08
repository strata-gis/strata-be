import type { Prisma, ProjectSaveMode } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

const withCurrentVersion = { currentVersion: true } satisfies Prisma.ProjectInclude;

export function createProjectsRepository(prisma: Database) {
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
        where: { ownerId },
        orderBy: { updatedAt: 'desc' },
        include: withCurrentVersion,
      });
    },

    findOwnedProject(ownerId: string, id: string) {
      return prisma.project.findFirst({ where: { id, ownerId }, include: withCurrentVersion });
    },

    /** Account row keyed by the authenticated user; carries the tier and the running byte total. */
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

    async nextVersionNumber(projectId: string): Promise<number> {
      const top = await prisma.projectVersion.findFirst({
        where: { projectId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      return (top?.version ?? 0) + 1;
    },

    createPendingVersion(input: {
      projectId: string;
      version: number;
      objectKey: string;
      sizeBytes: number;
      contentHash: string;
      mode: ProjectSaveMode;
      bundledLayers?: Prisma.InputJsonValue;
      savedById?: string | null;
      expiresAt: Date;
    }) {
      return prisma.projectVersion.create({
        data: {
          projectId: input.projectId,
          version: input.version,
          objectKey: input.objectKey,
          sizeBytes: BigInt(input.sizeBytes),
          contentHash: input.contentHash,
          mode: input.mode,
          uploadState: 'PENDING',
          bundledLayers: input.bundledLayers,
          savedById: input.savedById ?? null,
          expiresAt: input.expiresAt,
        },
      });
    },

    findVersion(projectId: string, versionId: string) {
      return prisma.projectVersion.findFirst({ where: { id: versionId, projectId } });
    },

    findCurrentVersion(projectId: string) {
      return prisma.projectVersion.findFirst({
        where: { projectId, uploadState: 'COMMITTED' },
        orderBy: { version: 'desc' },
      });
    },

    listVersions(projectId: string) {
      return prisma.projectVersion.findMany({ where: { projectId }, orderBy: { version: 'desc' } });
    },

    listCommittedVersionsDesc(projectId: string) {
      return prisma.projectVersion.findMany({
        where: { projectId, uploadState: 'COMMITTED' },
        orderBy: { version: 'desc' },
      });
    },

    /** Atomic commit: mark the version durable, point the project at it, bump the account total. */
    commitVersion(input: { projectId: string; versionId: string; ownerUserId: string; sizeBytes: number }) {
      const size = BigInt(input.sizeBytes);
      return prisma.$transaction(async (tx) => {
        const version = await tx.projectVersion.update({
          where: { id: input.versionId },
          data: { uploadState: 'COMMITTED', committedAt: new Date(), sizeBytes: size },
        });
        await tx.project.update({ where: { id: input.projectId }, data: { currentVersionId: input.versionId } });
        await tx.account.update({
          where: { userId: input.ownerUserId },
          data: { storageUsedBytes: { increment: size } },
        });
        return version;
      });
    },

    deleteVersion(versionId: string) {
      return prisma.projectVersion.delete({ where: { id: versionId } });
    },

    decrementAccountStorage(userId: string, bytes: number) {
      if (bytes <= 0) return Promise.resolve(null);
      return prisma.account.update({
        where: { userId },
        data: { storageUsedBytes: { decrement: BigInt(bytes) } },
      });
    },

    deleteProject(ownerId: string, id: string) {
      // Cascade removes project_versions (FK onDelete: Cascade). Returns count for the not-found guard.
      return prisma.project.deleteMany({ where: { id, ownerId } });
    },
  };
}

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
