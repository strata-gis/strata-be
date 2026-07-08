-- Cloud project storage — "save project to cloud".
-- Additive only. NOTE: the Prisma diff also emits `DROP INDEX "index_chunks_embeddingVector_idx"`
-- because the pgvector index is maintained by raw SQL outside the Prisma datamodel; that line is
-- intentionally omitted here (see 20260707000000_restore_index_pgvector_after_pricing_sync).

-- CreateEnum
CREATE TYPE "ProjectSaveMode" AS ENUM ('LIGHT', 'HEAVY');

-- CreateEnum
CREATE TYPE "ProjectUploadState" AS ENUM ('PENDING', 'COMMITTED', 'EXPIRED');

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "storageUsedBytes" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "maxVersionsRetained" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "storageQuotaMiB" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "fingerprint" TEXT,
    "currentVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_versions" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "contentHash" TEXT NOT NULL,
    "mode" "ProjectSaveMode" NOT NULL DEFAULT 'LIGHT',
    "uploadState" "ProjectUploadState" NOT NULL DEFAULT 'PENDING',
    "bundledLayers" JSONB,
    "savedById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "projects_currentVersionId_key" ON "projects"("currentVersionId");

-- CreateIndex
CREATE INDEX "projects_ownerId_updatedAt_idx" ON "projects"("ownerId", "updatedAt");

-- CreateIndex
CREATE INDEX "projects_workspaceId_idx" ON "projects"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_objectKey_key" ON "project_versions"("objectKey");

-- CreateIndex
CREATE INDEX "project_versions_projectId_uploadState_idx" ON "project_versions"("projectId", "uploadState");

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_projectId_version_key" ON "project_versions"("projectId", "version");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "project_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
