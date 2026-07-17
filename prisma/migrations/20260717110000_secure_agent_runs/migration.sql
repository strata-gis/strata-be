ALTER TABLE "agent_runs"
  ADD COLUMN "clientSessionId" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3),
  ADD COLUMN "revokedAt" TIMESTAMP(3);

CREATE INDEX "agent_runs_userId_clientSessionId_status_idx"
  ON "agent_runs"("userId", "clientSessionId", "status");

CREATE INDEX "agent_runs_expiresAt_idx" ON "agent_runs"("expiresAt");
