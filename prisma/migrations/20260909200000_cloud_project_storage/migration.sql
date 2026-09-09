-- Cloud project storage — "save project to cloud".
-- Additive only. Objects live in the existing Data Hub store (DATAHUB_STORAGE_DRIVER).

CREATE TYPE "ProjectSaveMode" AS ENUM ('LIGHT', 'HEAVY');

CREATE TYPE "ProjectUploadState" AS ENUM ('PENDING', 'COMMITTED', 'EXPIRED');

ALTER TABLE "accounts" ADD COLUMN "storageUsedBytes" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "plans" ADD COLUMN "maxVersionsRetained" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "storageQuotaMiB" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "fingerprint" TEXT,
    "currentVersionId" TEXT,
    "deletionRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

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
    "deletionRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "projects_currentVersionId_key" ON "projects"("currentVersionId");

CREATE INDEX "projects_ownerId_updatedAt_idx" ON "projects"("ownerId", "updatedAt");

CREATE INDEX "projects_workspaceId_idx" ON "projects"("workspaceId");

CREATE UNIQUE INDEX "project_versions_objectKey_key" ON "project_versions"("objectKey");

CREATE INDEX "project_versions_projectId_uploadState_idx" ON "project_versions"("projectId", "uploadState");

CREATE INDEX "project_versions_uploadState_expiresAt_idx" ON "project_versions"("uploadState", "expiresAt");

CREATE INDEX "project_versions_deletionRequestedAt_idx" ON "project_versions"("deletionRequestedAt");

CREATE UNIQUE INDEX "project_versions_projectId_version_key" ON "project_versions"("projectId", "version");

ALTER TABLE "projects" ADD CONSTRAINT "projects_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "projects" ADD CONSTRAINT "projects_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "projects" ADD CONSTRAINT "projects_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "project_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
