import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../core/errors.js';
import { requestIdentity } from '../../core/idempotency.js';
import { hasForbiddenGisContent } from '../../core/privacy.js';
import { generateOpaqueToken, hashToken } from '../../core/tokens.js';
import type { UserContext } from '../auth/auth.types.js';
import type { AgentJobsLeaseRepository } from '../agent-jobs/agent-jobs.lease.repository.js';
import type { AgentJobsService } from '../agent-jobs/agent-jobs.service.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import type { RemoteRunnerRepository } from './remote-runner.repository.js';

const PAIRING_TTL_MS = 10 * 60_000;
const OFFLINE_MS = 60_000;
const LEASE_MS = 90_000;

function taskView(task: { id: string; agentJobId: string; workspaceId: string; deviceId: string; capability: string;
  projectFingerprint: string; status: string; cancelRequested: boolean; createdAt: Date }) {
  return { ...task, createdAt: task.createdAt.toISOString() };
}

export function createRemoteRunnerService(deps: { enabled: boolean; repo: RemoteRunnerRepository; authorizeWorkspace: WorkspaceAuthorizer;
  agentJobs: Pick<AgentJobsService, 'ownedJob' | 'cancel'>; agentLease: Pick<AgentJobsLeaseRepository, 'finish'> }) {
  function assertEnabled() {
    if (!deps.enabled) throw forbidden('Remote runner is not enabled', 'remote_runner_disabled');
  }

  async function runner(credential: string | null, installationId: string) {
    assertEnabled();
    if (!credential) throw unauthorized('Missing runner credential', 'runner_credential_missing');
    const device = await deps.repo.findRunner(hashToken(credential), installationId);
    const installation = device?.installations[0];
    if (!device || !installation) throw unauthorized('Invalid runner credential', 'runner_credential_invalid');
    return { device, installation };
  }

  return {
    async createPairing(user: UserContext, input: { workspaceId: string; name: string }) {
      assertEnabled();
      await deps.authorizeWorkspace(user, input.workspaceId, 'manage');
      const code = `pair_${generateOpaqueToken(12)}`;
      const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
      const device = await deps.repo.createPairing({ ...input, pairedById: user.id, pairingCodeHash: hashToken(code), pairingExpiresAt: expiresAt });
      return { deviceId: device.id, code, expiresAt: expiresAt.toISOString() };
    },

    async pair(input: { code: string; platform: string; version: string; machineName?: string;
      capabilities: Array<{ name: string; metadata?: Record<string, unknown> }> }) {
      assertEnabled();
      const credential = `strata_runner_${generateOpaqueToken(32)}`;
      const paired = await deps.repo.consumePairing(hashToken(input.code), { ...input, credentialHash: hashToken(credential),
        credentialPrefix: credential.slice(0, 20) });
      if (!paired) throw unauthorized('Pairing code is invalid, expired, or already used', 'pairing_code_invalid');
      return { deviceId: paired.device.id, installationId: paired.installation.id, credential };
    },

    async heartbeat(credential: string | null, input: { installationId: string;
      capabilities?: Array<{ name: string; metadata?: Record<string, unknown> }> }) {
      const current = await runner(credential, input.installationId);
      await deps.repo.heartbeat(current.device.id, current.installation.id, input.capabilities);
      return { success: true };
    },

    async rotateCredential(credential: string | null, installationId: string) {
      const current = await runner(credential, installationId);
      const next = `strata_runner_${generateOpaqueToken(32)}`;
      await deps.repo.rotateCredential(current.device.id, hashToken(next), next.slice(0, 20));
      return { credential: next };
    },

    async listDevices(user: UserContext, workspaceId: string) {
      assertEnabled();
      await deps.authorizeWorkspace(user, workspaceId, 'read');
      const now = Date.now();
      return { items: (await deps.repo.listDevices(workspaceId)).map((device) => ({
        id: device.id, workspaceId: device.workspaceId, name: device.name,
        status: device.revokedAt ? 'REVOKED' : !device.lastSeenAt || now - device.lastSeenAt.getTime() > OFFLINE_MS ? 'OFFLINE' : 'ONLINE',
        lastSeenAt: device.lastSeenAt?.toISOString() ?? null, revokedAt: device.revokedAt?.toISOString() ?? null,
        capabilities: device.installations[0]?.capabilities.map((item) => item.name) ?? [],
      })) };
    },

    async revoke(user: UserContext, id: string) {
      assertEnabled();
      const device = await deps.repo.findDevice(id);
      if (!device) throw notFound('Device not found', 'device_not_found');
      await deps.authorizeWorkspace(user, device.workspaceId, 'manage');
      const tasks = await deps.repo.activeTasksForDevice(id);
      await deps.repo.revokeDevice(id);
      for (const task of tasks) {
        await deps.repo.requestCancel(task.id);
        await deps.agentLease.finish(task.agentJobId, null, { status: 'CANCELLED', errorCode: 'runner_revoked' });
      }
      return { success: true };
    },

    async createTask(user: UserContext, input: { workspaceId: string; agentJobId: string; deviceId: string; capability: string;
      projectFingerprint: string; payload: Record<string, unknown> }, idempotencyKey: unknown) {
      assertEnabled();
      await deps.authorizeWorkspace(user, input.workspaceId, 'write');
      const job = await deps.agentJobs.ownedJob(user, input.agentJobId, 'write');
      if (job.workspaceId !== input.workspaceId || job.executorKind !== 'DEVICE') {
        throw conflict('Agent job is not a device job in this workspace', 'remote_task_job_mismatch');
      }
      const device = await deps.repo.findDevice(input.deviceId);
      if (!device || device.workspaceId !== input.workspaceId || device.revokedAt) throw notFound('Device not found', 'device_not_found');
      if (!await deps.repo.deviceHasCapability(input.deviceId, input.capability)) {
        throw conflict('Device does not advertise the requested capability', 'runner_capability_missing');
      }
      if (hasForbiddenGisContent(input.payload)) throw badRequest('Remote task payload must be metadata-only', 'remote_task_payload_forbidden');
      const identity = requestIdentity(user.id, idempotencyKey, 'remote_agent_task', input);
      const existing = await deps.repo.findTaskByKey(input.workspaceId, identity.key);
      if (existing) {
        if (existing.payloadHash !== identity.payloadHash) throw conflict('Idempotency key already used with another task', 'idempotency_conflict');
        return taskView(existing);
      }
      try {
        return taskView(await deps.repo.createTask({ ...input, idempotencyKey: identity.key, payloadHash: identity.payloadHash }));
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
        const raced = await deps.repo.findTaskByKey(input.workspaceId, identity.key);
        if (!raced || raced.payloadHash !== identity.payloadHash) throw error;
        return taskView(raced);
      }
    },

    async listTasks(user: UserContext, workspaceId: string, status?: string) {
      assertEnabled();
      await deps.authorizeWorkspace(user, workspaceId, 'read');
      return { items: (await deps.repo.listTasks(workspaceId, status)).map(taskView) };
    },

    async getTask(user: UserContext, id: string) {
      assertEnabled();
      const task = await deps.repo.findTask(id);
      if (!task) throw notFound('Remote task not found', 'remote_task_not_found');
      await deps.authorizeWorkspace(user, task.workspaceId, 'read');
      const events = await deps.repo.listTaskEvents(id);
      return { ...taskView(task), events: events.map((event) => ({ seq: event.seq, type: event.type,
        data: event.data as Record<string, unknown>, createdAt: event.createdAt.toISOString() })) };
    },

    async claim(credential: string | null, installationId: string) {
      const current = await runner(credential, installationId);
      await deps.repo.heartbeat(current.device.id, installationId);
      const capabilities = current.installation.capabilities.filter((item) => item.enabled).map((item) => item.name);
      const leaseToken = `lease_${generateOpaqueToken(32)}`;
      const expiresAt = new Date(Date.now() + LEASE_MS);
      const task = await deps.repo.claim(current.device.id, installationId, capabilities, hashToken(leaseToken), expiresAt);
      return { task: task ? { ...taskView(task), payload: task.payload as Record<string, unknown>, leaseToken,
        leaseExpiresAt: expiresAt.toISOString() } : null };
    },

    async progress(credential: string | null, taskId: string, input: { installationId: string; leaseToken: string; requestId: string;
      phase: string; done: number; total: number; data?: Record<string, unknown> }) {
      await runner(credential, input.installationId);
      const task = await deps.repo.progress(taskId, hashToken(input.leaseToken), { ...input, expiresAt: new Date(Date.now() + LEASE_MS) });
      if (!task) throw conflict('Task lease is invalid or expired', 'task_lease_lost');
      if (task.cancelRequested) throw conflict('Task was cancelled', 'remote_task_cancelled');
      return { success: true };
    },

    async result(credential: string | null, taskId: string, input: { installationId: string; leaseToken: string; requestId: string;
      status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED'; result?: Record<string, unknown>; errorCode?: string }) {
      await runner(credential, input.installationId);
      if (await deps.repo.findRequest(taskId, input.requestId)) return { success: true };
      const lease = await deps.repo.findLease(taskId, input.installationId, hashToken(input.leaseToken));
      if (!lease) throw conflict('Task lease is invalid or expired', 'task_lease_lost');
      await deps.agentLease.finish(lease.task.agentJobId, null, { status: input.status, result: input.result,
        errorCode: input.status === 'FAILED' ? input.errorCode ?? 'remote_task_failed' : undefined });
      const task = await deps.repo.finishTask(taskId, hashToken(input.leaseToken), input);
      if (!task) throw conflict('Task lease is invalid or expired', 'task_lease_lost');
      return { success: true };
    },

    async cancel(user: UserContext, id: string) {
      assertEnabled();
      const task = await deps.repo.findTask(id);
      if (!task) throw notFound('Remote task not found', 'remote_task_not_found');
      await deps.authorizeWorkspace(user, task.workspaceId, 'write');
      await deps.repo.requestCancel(id);
      await deps.agentJobs.cancel(user, task.agentJobId);
      await deps.agentLease.finish(task.agentJobId, null, { status: 'CANCELLED', errorCode: 'remote_task_cancelled' });
      return { success: true };
    },
  };
}

export type RemoteRunnerService = ReturnType<typeof createRemoteRunnerService>;
