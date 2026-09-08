-- CreateEnum
CREATE TYPE "DiscoveryRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "data_jobs" ADD COLUMN "discoveryRunId" TEXT;

-- CreateTable
CREATE TABLE "discovery_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'QUEUED',
    "brief" JSONB NOT NULL,
    "metadata" JSONB,
    "creditHoldId" TEXT,
    "error" TEXT,
    "storagePath" TEXT,
    "sizeBytes" BIGINT,
    "sha256" TEXT,
    "expiresAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discovery_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discovery_runs_creditHoldId_key" ON "discovery_runs"("creditHoldId");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_runs_storagePath_key" ON "discovery_runs"("storagePath");

-- CreateIndex
CREATE INDEX "discovery_runs_userId_status_createdAt_idx" ON "discovery_runs"("userId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "data_jobs_discoveryRunId_status_idx" ON "data_jobs"("discoveryRunId", "status");

-- AddForeignKey
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_creditHoldId_fkey" FOREIGN KEY ("creditHoldId") REFERENCES "credit_holds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_jobs" ADD CONSTRAINT "data_jobs_discoveryRunId_fkey" FOREIGN KEY ("discoveryRunId") REFERENCES "discovery_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
