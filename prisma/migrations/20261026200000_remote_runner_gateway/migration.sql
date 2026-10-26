CREATE TABLE "devices" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "pairedById" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "pairingCodeHash" TEXT,
  "pairingExpiresAt" TIMESTAMP(3),
  "credentialHash" TEXT,
  "credentialPrefix" TEXT,
  "lastSeenAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "runner_installations" (
  "id" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "machineName" TEXT,
  "lastSeenAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "runner_installations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "runner_capabilities" (
  "id" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "runner_capabilities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "remote_agent_tasks" (
  "id" TEXT NOT NULL,
  "agentJobId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "installationId" TEXT,
  "capability" TEXT NOT NULL,
  "projectFingerprint" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "idempotencyKey" TEXT NOT NULL,
  "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
  "eventSeq" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "remote_agent_tasks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_leases" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "releasedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "task_leases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_events" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "type" TEXT NOT NULL,
  "data" JSONB NOT NULL DEFAULT '{}',
  "requestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "devices_pairingCodeHash_key" ON "devices"("pairingCodeHash");
CREATE UNIQUE INDEX "devices_credentialHash_key" ON "devices"("credentialHash");
CREATE INDEX "devices_workspaceId_createdAt_idx" ON "devices"("workspaceId", "createdAt");
CREATE INDEX "devices_lastSeenAt_revokedAt_idx" ON "devices"("lastSeenAt", "revokedAt");
CREATE INDEX "runner_installations_deviceId_lastSeenAt_idx" ON "runner_installations"("deviceId", "lastSeenAt");
CREATE UNIQUE INDEX "runner_capabilities_installationId_name_key" ON "runner_capabilities"("installationId", "name");
CREATE UNIQUE INDEX "remote_agent_tasks_agentJobId_key" ON "remote_agent_tasks"("agentJobId");
CREATE UNIQUE INDEX "remote_agent_tasks_workspaceId_idempotencyKey_key" ON "remote_agent_tasks"("workspaceId", "idempotencyKey");
CREATE INDEX "remote_agent_tasks_deviceId_status_createdAt_idx" ON "remote_agent_tasks"("deviceId", "status", "createdAt");
CREATE INDEX "remote_agent_tasks_workspaceId_status_createdAt_idx" ON "remote_agent_tasks"("workspaceId", "status", "createdAt");
CREATE UNIQUE INDEX "task_leases_tokenHash_key" ON "task_leases"("tokenHash");
CREATE INDEX "task_leases_taskId_expiresAt_idx" ON "task_leases"("taskId", "expiresAt");
CREATE INDEX "task_leases_installationId_expiresAt_idx" ON "task_leases"("installationId", "expiresAt");
CREATE UNIQUE INDEX "task_events_requestId_key" ON "task_events"("requestId");
CREATE UNIQUE INDEX "task_events_taskId_seq_key" ON "task_events"("taskId", "seq");

ALTER TABLE "devices" ADD CONSTRAINT "devices_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "devices" ADD CONSTRAINT "devices_pairedById_fkey" FOREIGN KEY ("pairedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "runner_installations" ADD CONSTRAINT "runner_installations_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "runner_capabilities" ADD CONSTRAINT "runner_capabilities_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "runner_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remote_agent_tasks" ADD CONSTRAINT "remote_agent_tasks_agentJobId_fkey" FOREIGN KEY ("agentJobId") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remote_agent_tasks" ADD CONSTRAINT "remote_agent_tasks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remote_agent_tasks" ADD CONSTRAINT "remote_agent_tasks_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "remote_agent_tasks" ADD CONSTRAINT "remote_agent_tasks_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "runner_installations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "task_leases" ADD CONSTRAINT "task_leases_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "remote_agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_leases" ADD CONSTRAINT "task_leases_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "runner_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "remote_agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
