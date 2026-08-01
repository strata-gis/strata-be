-- Registry and asynchronous jobs for the workspace knowledge base.
CREATE TYPE "IndexedFileSource" AS ENUM ('knowledge', 'chat_promote');
CREATE TYPE "IndexedFileStatus" AS ENUM ('pending', 'running', 'done', 'failed', 'deleting');
CREATE TYPE "IndexJobType" AS ENUM ('embedding', 'purge_file', 'purge_workspace');
CREATE TYPE "IndexJobStatus" AS ENUM ('pending', 'running', 'done', 'failed');

ALTER TABLE "workspaces" ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);

-- Existing databases may contain repeated pending invites. Keep the newest row.
DELETE FROM "workspace_members" older
USING "workspace_members" newer
WHERE older."workspaceId" = newer."workspaceId"
  AND older."email" IS NOT DISTINCT FROM newer."email"
  AND (older."updatedAt", older."id") < (newer."updatedAt", newer."id");

CREATE UNIQUE INDEX "workspace_members_workspaceId_email_key"
  ON "workspace_members"("workspaceId", "email");

CREATE TABLE "indexed_files" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "path" TEXT,
  "mimeType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "source" "IndexedFileSource" NOT NULL DEFAULT 'knowledge',
  "contentHash" TEXT NOT NULL,
  "uploaderId" TEXT,
  "uploaderEmail" TEXT,
  "contentOptIn" BOOLEAN NOT NULL,
  "status" "IndexedFileStatus" NOT NULL DEFAULT 'pending',
  "chatSessionId" TEXT,
  "chatMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "indexed_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "index_jobs" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "fileId" TEXT,
  "type" "IndexJobType" NOT NULL,
  "status" "IndexJobStatus" NOT NULL DEFAULT 'pending',
  "requesterId" TEXT,
  "requesterEmail" TEXT,
  "holdId" TEXT,
  "credits" INTEGER,
  "payload" JSONB,
  "error" TEXT,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "index_jobs_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "index_chunks" ADD COLUMN "indexedFileId" TEXT;

CREATE UNIQUE INDEX "indexed_files_workspaceId_contentHash_source_key"
  ON "indexed_files"("workspaceId", "contentHash", "source");
CREATE INDEX "indexed_files_workspaceId_status_idx" ON "indexed_files"("workspaceId", "status");
CREATE INDEX "index_jobs_workspaceId_status_idx" ON "index_jobs"("workspaceId", "status");
CREATE INDEX "index_jobs_fileId_createdAt_idx" ON "index_jobs"("fileId", "createdAt");
CREATE INDEX "index_chunks_indexedFileId_idx" ON "index_chunks"("indexedFileId");

ALTER TABLE "indexed_files" ADD CONSTRAINT "indexed_files_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "indexed_files" ADD CONSTRAINT "indexed_files_uploaderId_fkey"
  FOREIGN KEY ("uploaderId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "index_jobs" ADD CONSTRAINT "index_jobs_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "index_jobs" ADD CONSTRAINT "index_jobs_fileId_fkey"
  FOREIGN KEY ("fileId") REFERENCES "indexed_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "index_chunks" ADD CONSTRAINT "index_chunks_indexedFileId_fkey"
  FOREIGN KEY ("indexedFileId") REFERENCES "indexed_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
