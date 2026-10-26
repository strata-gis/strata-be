CREATE TYPE "AgentJobExecutorKind" AS ENUM ('SERVER', 'DEVICE', 'GIS_WORKER');

ALTER TABLE "agent_jobs"
  ADD COLUMN "executorKind" "AgentJobExecutorKind" NOT NULL DEFAULT 'SERVER',
  ADD COLUMN "gisWorkerRunId" TEXT;

ALTER TABLE "gis_worker_runs" ADD COLUMN "workspaceId" TEXT;

-- Historical jobs predate mandatory workspace isolation. Give each affected owner one
-- deterministic migration workspace instead of inventing a global tenant.
INSERT INTO "workspaces" ("id", "ownerId", "fingerprint", "name", "createdAt", "updatedAt")
SELECT 'aj-' || substr(md5(source."userId"), 1, 24), source."userId", 'agent-jobs-migrated',
       'Agent jobs migrated', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (
  SELECT job."userId" FROM "agent_jobs" AS job
  WHERE job."workspaceId" IS NULL OR NOT EXISTS (SELECT 1 FROM "workspaces" AS valid WHERE valid."id" = job."workspaceId")
  UNION
  SELECT "userId" FROM "gis_worker_runs"
) AS source
ON CONFLICT ("ownerId", "fingerprint") DO NOTHING;

UPDATE "agent_jobs" AS job
SET "workspaceId" = workspace."id"
FROM "workspaces" AS workspace
WHERE (job."workspaceId" IS NULL OR NOT EXISTS (SELECT 1 FROM "workspaces" AS valid WHERE valid."id" = job."workspaceId"))
  AND workspace."ownerId" = job."userId"
  AND workspace."fingerprint" = 'agent-jobs-migrated';

UPDATE "gis_worker_runs" AS run
SET "workspaceId" = workspace."id"
FROM "workspaces" AS workspace
WHERE run."workspaceId" IS NULL
  AND workspace."ownerId" = run."userId"
  AND workspace."fingerprint" = 'agent-jobs-migrated';

ALTER TABLE "agent_jobs" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "gis_worker_runs" ALTER COLUMN "workspaceId" SET NOT NULL;

CREATE UNIQUE INDEX "agent_jobs_gisWorkerRunId_key" ON "agent_jobs"("gisWorkerRunId");
CREATE INDEX "agent_jobs_workspaceId_status_createdAt_idx" ON "agent_jobs"("workspaceId", "status", "createdAt");
CREATE INDEX "gis_worker_runs_workspaceId_createdAt_idx" ON "gis_worker_runs"("workspaceId", "createdAt");

ALTER TABLE "agent_jobs"
  ADD CONSTRAINT "agent_jobs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "agent_jobs_gisWorkerRunId_fkey" FOREIGN KEY ("gisWorkerRunId") REFERENCES "gis_worker_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "gis_worker_runs"
  ADD CONSTRAINT "gis_worker_runs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "agent_job_reviews" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "reviewerId" TEXT NOT NULL,
  "reviewerRole" TEXT NOT NULL,
  "motivation" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "diff" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agent_job_reviews_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expert_decisions" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "reviewerId" TEXT NOT NULL,
  "reviewerRole" TEXT NOT NULL,
  "motivation" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "diff" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expert_decisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "agent_job_reviews_jobId_createdAt_idx" ON "agent_job_reviews"("jobId", "createdAt");
CREATE INDEX "agent_job_reviews_reviewerId_createdAt_idx" ON "agent_job_reviews"("reviewerId", "createdAt");
CREATE INDEX "expert_decisions_jobId_createdAt_idx" ON "expert_decisions"("jobId", "createdAt");
CREATE INDEX "expert_decisions_reviewerId_createdAt_idx" ON "expert_decisions"("reviewerId", "createdAt");

ALTER TABLE "agent_job_reviews"
  ADD CONSTRAINT "agent_job_reviews_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "agent_job_reviews_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "expert_decisions"
  ADD CONSTRAINT "expert_decisions_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "expert_decisions_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
