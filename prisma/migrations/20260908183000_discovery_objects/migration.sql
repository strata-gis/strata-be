-- CreateTable
CREATE TABLE "discovery_objects" (
    "path" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "discovery_objects_pkey" PRIMARY KEY ("path")
);

-- CreateIndex
CREATE INDEX "discovery_objects_expiresAt_deletedAt_idx" ON "discovery_objects"("expiresAt", "deletedAt");

-- CreateIndex
CREATE INDEX "discovery_objects_runId_kind_idx" ON "discovery_objects"("runId", "kind");

