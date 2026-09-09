-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DiscoveryRunStatus" ADD VALUE 'PARTIAL';
ALTER TYPE "DiscoveryRunStatus" ADD VALUE 'CANCELLED';

-- DropForeignKey
ALTER TABLE "catalog_harvests" DROP CONSTRAINT "catalog_harvests_endpointId_fkey";

-- DropIndex
DROP INDEX "index_chunks_embeddingVector_idx";

-- AlterTable
ALTER TABLE "discovery_runs" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "budgetCredits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "deadline" TIMESTAMP(3),
ADD COLUMN     "leaseToken" TEXT,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "planId" TEXT,
ADD COLUMN     "planVersion" INTEGER,
ADD COLUMN     "selection" JSONB,
ADD COLUMN     "spentCredits" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "discovery_plans" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'QUEUED',
    "phase" TEXT NOT NULL DEFAULT 'registry',
    "version" INTEGER NOT NULL DEFAULT 1,
    "brief" JSONB NOT NULL,
    "profile" JSONB NOT NULL,
    "budgetCredits" INTEGER NOT NULL,
    "spentCredits" INTEGER NOT NULL DEFAULT 0,
    "prices" JSONB NOT NULL,
    "coverage" JSONB NOT NULL,
    "creditHoldId" TEXT,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "deadline" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "discovery_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_candidates" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "rank" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discovery_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_requests" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discovery_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_steps" (
    "id" TEXT NOT NULL,
    "planId" TEXT,
    "runId" TEXT,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'QUEUED',
    "input" JSONB NOT NULL,
    "output" JSONB,
    "error" TEXT,
    "costCredits" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "discovery_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_dispatches" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "discovery_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_reviews" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "planId" TEXT NOT NULL,
    "runId" TEXT,
    "decision" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discovery_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discovery_plans_creditHoldId_key" ON "discovery_plans"("creditHoldId");

-- CreateIndex
CREATE INDEX "discovery_plans_userId_createdAt_idx" ON "discovery_plans"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_candidates_planId_key_key" ON "discovery_candidates"("planId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_requests_resourceId_key" ON "discovery_requests"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_requests_userId_key_key" ON "discovery_requests"("userId", "key");

-- CreateIndex
CREATE INDEX "discovery_steps_status_leaseUntil_nextAttemptAt_idx" ON "discovery_steps"("status", "leaseUntil", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_steps_planId_key_key" ON "discovery_steps"("planId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_steps_runId_key_key" ON "discovery_steps"("runId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_dispatches_stepId_key" ON "discovery_dispatches"("stepId");

-- CreateIndex
CREATE INDEX "discovery_dispatches_sentAt_nextAttemptAt_idx" ON "discovery_dispatches"("sentAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "discovery_reviews_userId_workspaceId_createdAt_idx" ON "discovery_reviews"("userId", "workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_planId_fkey" FOREIGN KEY ("planId") REFERENCES "discovery_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_harvests" ADD CONSTRAINT "catalog_harvests_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "data_source_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_plans" ADD CONSTRAINT "discovery_plans_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_candidates" ADD CONSTRAINT "discovery_candidates_planId_fkey" FOREIGN KEY ("planId") REFERENCES "discovery_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_requests" ADD CONSTRAINT "discovery_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_steps" ADD CONSTRAINT "discovery_steps_planId_fkey" FOREIGN KEY ("planId") REFERENCES "discovery_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_steps" ADD CONSTRAINT "discovery_steps_runId_fkey" FOREIGN KEY ("runId") REFERENCES "discovery_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_dispatches" ADD CONSTRAINT "discovery_dispatches_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "discovery_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_reviews" ADD CONSTRAINT "discovery_reviews_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_reviews" ADD CONSTRAINT "discovery_reviews_planId_fkey" FOREIGN KEY ("planId") REFERENCES "discovery_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_reviews" ADD CONSTRAINT "discovery_reviews_runId_fkey" FOREIGN KEY ("runId") REFERENCES "discovery_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE discovery_steps ADD CONSTRAINT discovery_step_owner CHECK (("planId" IS NULL) <> ("runId" IS NULL));
ALTER TABLE discovery_plans ADD CONSTRAINT discovery_plan_budget CHECK ("budgetCredits" >= 0 AND "spentCredits" >= 0 AND "spentCredits" <= "budgetCredits");
ALTER TABLE discovery_runs ADD CONSTRAINT discovery_run_budget CHECK ("budgetCredits" >= 0 AND "spentCredits" >= 0 AND "spentCredits" <= "budgetCredits");
CREATE FUNCTION discovery_immutable_selection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."planId" IS NOT NULL AND (NEW."planId" IS DISTINCT FROM OLD."planId" OR NEW."planVersion" IS DISTINCT FROM OLD."planVersion" OR NEW.selection IS DISTINCT FROM OLD.selection OR NEW."budgetCredits" IS DISTINCT FROM OLD."budgetCredits") THEN
    RAISE EXCEPTION 'Discovery selection is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER discovery_selection_guard BEFORE UPDATE ON discovery_runs FOR EACH ROW EXECUTE FUNCTION discovery_immutable_selection();
