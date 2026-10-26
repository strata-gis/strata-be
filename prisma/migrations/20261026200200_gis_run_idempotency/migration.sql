ALTER TABLE "gis_worker_runs"
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "payloadHash" TEXT;

CREATE UNIQUE INDEX "gis_worker_runs_workspaceId_idempotencyKey_key"
  ON "gis_worker_runs"("workspaceId", "idempotencyKey");
