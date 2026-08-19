CREATE TYPE "AgentRunStatus" AS ENUM ('blocked', 'approval_required', 'approved', 'completed', 'revoked', 'expired');

UPDATE "agent_runs"
SET status = 'revoked'
WHERE status NOT IN ('blocked', 'approval_required', 'approved', 'completed', 'revoked', 'expired');

ALTER TABLE "agent_runs"
  ALTER COLUMN "status" TYPE "AgentRunStatus" USING "status"::"AgentRunStatus";

ALTER TABLE "agent_runs"
  ADD COLUMN "maxExpiresAt" TIMESTAMP(3);

CREATE INDEX "agent_runs_maxExpiresAt_idx" ON "agent_runs"("maxExpiresAt");
