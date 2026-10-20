-- CreateEnum
CREATE TYPE "AgentJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'AWAITING_APPROVAL', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "agent_jobs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "agentVersion" INTEGER NOT NULL,
    "origin" TEXT NOT NULL,
    "status" "AgentJobStatus" NOT NULL DEFAULT 'QUEUED',
    "phase" TEXT NOT NULL DEFAULT 'queued',
    "progressDone" INTEGER NOT NULL DEFAULT 0,
    "progressTotal" INTEGER NOT NULL DEFAULT 0,
    "input" JSONB NOT NULL,
    "inputHash" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "prices" JSONB NOT NULL,
    "budgetCredits" INTEGER NOT NULL,
    "spentCredits" INTEGER NOT NULL DEFAULT 0,
    "creditHoldId" TEXT,
    "pendingGate" TEXT,
    "approvedGates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "approvalExpiresAt" TIMESTAMP(3),
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "result" JSONB,
    "errorCode" TEXT,
    "error" TEXT,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "dispatchedAt" TIMESTAMP(3),
    "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
    "dispatchError" TEXT,
    "eventSeq" INTEGER NOT NULL DEFAULT 0,
    "deadline" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "clientSessionId" TEXT,
    "agentRunId" TEXT,
    "chatSessionId" TEXT,
    "workspaceId" TEXT,
    "agentMode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "agent_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_job_operations" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "output" JSONB,
    "errorCode" TEXT,
    "costCredits" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "agent_job_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_job_events" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_job_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_job_artifacts" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "downloadable" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_job_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_jobs_creditHoldId_key" ON "agent_jobs"("creditHoldId");

-- CreateIndex
CREATE INDEX "agent_jobs_userId_status_createdAt_idx" ON "agent_jobs"("userId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "agent_jobs_userId_chatSessionId_createdAt_idx" ON "agent_jobs"("userId", "chatSessionId", "createdAt");

-- CreateIndex
CREATE INDEX "agent_jobs_status_leaseUntil_idx" ON "agent_jobs"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "agent_jobs_status_dispatchedAt_nextDispatchAt_idx" ON "agent_jobs"("status", "dispatchedAt", "nextDispatchAt");

-- CreateIndex
CREATE INDEX "agent_jobs_expiresAt_idx" ON "agent_jobs"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_jobs_userId_idempotencyKey_key" ON "agent_jobs"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "agent_job_operations_jobId_key_key" ON "agent_job_operations"("jobId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "agent_job_events_jobId_seq_key" ON "agent_job_events"("jobId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "agent_job_artifacts_storagePath_key" ON "agent_job_artifacts"("storagePath");

-- CreateIndex
CREATE INDEX "agent_job_artifacts_expiresAt_deletedAt_idx" ON "agent_job_artifacts"("expiresAt", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_job_artifacts_jobId_name_key" ON "agent_job_artifacts"("jobId", "name");

-- AddForeignKey
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_creditHoldId_fkey" FOREIGN KEY ("creditHoldId") REFERENCES "credit_holds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_job_operations" ADD CONSTRAINT "agent_job_operations_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_job_events" ADD CONSTRAINT "agent_job_events_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_job_artifacts" ADD CONSTRAINT "agent_job_artifacts_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
