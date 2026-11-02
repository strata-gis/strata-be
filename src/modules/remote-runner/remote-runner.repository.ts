import { conflict } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { Database } from '../../core/prisma.js';
import type { Prisma } from '../../generated/prisma/index.js';
import { createFinishAgentJobInTransaction, type TerminalOutcome } from '../agent-jobs/agent-jobs.lease.repository.js';

const TERMINAL_TASK_STATUSES = ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] as const;

async function lockTask(tx: Prisma.TransactionClient, taskId: string) {
  await tx.$queryRaw`SELECT id FROM remote_agent_tasks WHERE id = ${taskId} FOR UPDATE`;
  return tx.remoteAgentTask.findUniqueOrThrow({ where: { id: taskId } });
}

async function appendEvent(tx: Prisma.TransactionClient, taskId: string, type: string, data: Record<string, unknown> = {}, requestId?: string) {
  const task = await tx.remoteAgentTask.update({ where: { id: taskId }, data: { eventSeq: { increment: 1 } }, select: { eventSeq: true } });
  return tx.taskEvent.create({ data: { taskId, seq: task.eventSeq, type, data: toJsonValue(data), requestId } });
}

export function createRemoteRunnerRepository(prisma: Database) {
  const finishAgentJob = createFinishAgentJobInTransaction(prisma);

  async function cancelTaskInTransaction(tx: Prisma.TransactionClient, taskId: string, reason: string) {
    const task = await lockTask(tx, taskId);
    if (TERMINAL_TASK_STATUSES.includes(task.status as typeof TERMINAL_TASK_STATUSES[number])) return task;
    await finishAgentJob(tx, task.agentJobId, null, { status: 'CANCELLED', errorCode: reason });
    const now = new Date();
    const cancelled = await tx.remoteAgentTask.update({ where: { id: taskId }, data: {
      cancelRequested: true, status: 'CANCELLED', finishedAt: now,
    } });
    await tx.taskLease.updateMany({ where: { taskId, releasedAt: null }, data: { releasedAt: now } });
    await appendEvent(tx, taskId, 'terminal', { status: 'CANCELLED', reason });
    return cancelled;
  }

  return {
    createPairing(input: { workspaceId: string; pairedById: string; name: string; pairingCodeHash: string; pairingExpiresAt: Date }) {
      return prisma.device.create({ data: input });
    },
    async consumePairing(codeHash: string, input: { credentialHash: string; credentialPrefix: string; platform: string; version: string;
      machineName?: string; capabilities: Array<{ name: string; metadata?: Record<string, unknown> }> }) {
      return prisma.$transaction(async (tx) => {
        const device = await tx.device.findUnique({ where: { pairingCodeHash: codeHash } });
        if (!device || device.revokedAt || !device.pairingExpiresAt || device.pairingExpiresAt <= new Date()) return null;
        const claimed = await tx.device.updateMany({ where: { id: device.id, pairingCodeHash: codeHash }, data: {
          pairingCodeHash: null, pairingExpiresAt: null, credentialHash: input.credentialHash, credentialPrefix: input.credentialPrefix,
          status: 'ONLINE', lastSeenAt: new Date() } });
        if (!claimed.count) return null;
        const installation = await tx.runnerInstallation.create({ data: { deviceId: device.id, platform: input.platform,
          version: input.version, machineName: input.machineName, lastSeenAt: new Date(), capabilities: { create: input.capabilities.map((item) => ({
            name: item.name, metadata: toJsonValue(item.metadata ?? {}) })) } } });
        return { device, installation };
      });
    },
    findRunner(credentialHash: string, installationId: string) {
      return prisma.device.findFirst({ where: { credentialHash, revokedAt: null, installations: { some: { id: installationId, revokedAt: null } } },
        include: { installations: { where: { id: installationId, revokedAt: null }, include: { capabilities: true } } } });
    },
    async heartbeat(deviceId: string, installationId: string, capabilities?: Array<{ name: string; metadata?: Record<string, unknown> }>) {
      const now = new Date();
      return prisma.$transaction(async (tx) => {
        await tx.device.update({ where: { id: deviceId }, data: { status: 'ONLINE', lastSeenAt: now } });
        await tx.runnerInstallation.update({ where: { id: installationId }, data: { lastSeenAt: now } });
        if (capabilities) {
          await tx.runnerCapability.deleteMany({ where: { installationId, name: { notIn: capabilities.map((item) => item.name) } } });
          for (const item of capabilities) await tx.runnerCapability.upsert({ where: { installationId_name: { installationId, name: item.name } },
            create: { installationId, name: item.name, metadata: toJsonValue(item.metadata ?? {}) },
            update: { enabled: true, metadata: toJsonValue(item.metadata ?? {}) } });
        }
      });
    },
    rotateCredential(deviceId: string, credentialHash: string, credentialPrefix: string) {
      return prisma.device.update({ where: { id: deviceId }, data: { credentialHash, credentialPrefix } });
    },
    listDevices(workspaceId: string) {
      return prisma.device.findMany({ where: { workspaceId }, include: { installations: { where: { revokedAt: null },
        include: { capabilities: { where: { enabled: true } } }, orderBy: { createdAt: 'desc' }, take: 1 } }, orderBy: { createdAt: 'desc' } });
    },
    revokeDevice(id: string) {
      return prisma.$transaction(async (tx) => {
        const now = new Date();
        await tx.device.update({ where: { id }, data: { status: 'REVOKED', revokedAt: now, credentialHash: null,
          pairingCodeHash: null, pairingExpiresAt: null } });
        await tx.runnerInstallation.updateMany({ where: { deviceId: id }, data: { revokedAt: now } });
        const tasks = await tx.remoteAgentTask.findMany({ where: { deviceId: id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
        for (const task of tasks) await cancelTaskInTransaction(tx, task.id, 'runner_revoked');
      });
    },
    findDevice(id: string) { return prisma.device.findUnique({ where: { id } }); },
    async deviceHasCapability(deviceId: string, capability: string) {
      return (await prisma.runnerCapability.count({ where: { name: capability, enabled: true,
        installation: { deviceId, revokedAt: null } } })) > 0;
    },
    findTask(id: string) { return prisma.remoteAgentTask.findUnique({ where: { id } }); },
    listTasks(workspaceId: string, status?: string) {
      return prisma.remoteAgentTask.findMany({ where: { workspaceId, ...(status ? { status } : {}) },
        orderBy: { createdAt: 'desc' }, take: 100 });
    },
    listTaskEvents(taskId: string) {
      return prisma.taskEvent.findMany({ where: { taskId }, orderBy: { seq: 'asc' }, take: 500 });
    },
    findTaskByKey(workspaceId: string, idempotencyKey: string) {
      return prisma.remoteAgentTask.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey } } });
    },
    async createTask(input: { agentJobId: string; workspaceId: string; deviceId: string; capability: string; projectFingerprint: string;
      payload: Record<string, unknown>; idempotencyKey: string; payloadHash: string }) {
      return prisma.$transaction(async (tx) => {
        const task = await tx.remoteAgentTask.create({ data: { ...input, payload: toJsonValue(input.payload), eventSeq: 1 } });
        await tx.taskEvent.create({ data: { taskId: task.id, seq: 1, type: 'created', data: toJsonValue({ capability: input.capability }) } });
        return task;
      });
    },
    async claim(deviceId: string, installationId: string, capabilities: string[], tokenHash: string, expiresAt: Date) {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(87211402, hashtext(${deviceId}))`;
        const now = new Date();
        const task = await tx.remoteAgentTask.findFirst({ where: { deviceId, cancelRequested: false,
          OR: [{ status: 'QUEUED' }, { status: 'RUNNING', leases: { none: { releasedAt: null, expiresAt: { gt: now } } } }],
          capability: { in: capabilities }, agentJob: { deadline: { gt: new Date() }, cancelRequested: false } }, orderBy: { createdAt: 'asc' } });
        if (!task) return null;
        const claimed = await tx.remoteAgentTask.updateMany({ where: { id: task.id, status: task.status }, data: {
          status: 'RUNNING', installationId, startedAt: task.startedAt ?? new Date() } });
        if (!claimed.count) return null;
        await tx.taskLease.updateMany({ where: { taskId: task.id, releasedAt: null }, data: { releasedAt: new Date() } });
        await tx.taskLease.create({ data: { taskId: task.id, installationId, tokenHash, expiresAt } });
        await tx.agentJob.update({ where: { id: task.agentJobId }, data: { status: 'RUNNING', phase: 'device', startedAt: task.startedAt ?? new Date() } });
        await appendEvent(tx, task.id, 'claimed', { installationId, leaseExpiresAt: expiresAt.toISOString() });
        return tx.remoteAgentTask.findUniqueOrThrow({ where: { id: task.id } });
      });
    },
    async progress(taskId: string, tokenHash: string, input: { installationId: string; requestId: string; phase: string; done: number; total: number;
      data?: Record<string, unknown>; expiresAt: Date }) {
      return prisma.$transaction(async (tx) => {
        const replay = await tx.taskEvent.findFirst({ where: { taskId, requestId: input.requestId } });
        if (replay) return tx.remoteAgentTask.findUnique({ where: { id: taskId } });
        const lease = await tx.taskLease.findFirst({ where: { taskId, installationId: input.installationId, tokenHash, releasedAt: null,
          expiresAt: { gt: new Date() } }, include: { task: true } });
        if (!lease) return null;
        await tx.taskLease.update({ where: { id: lease.id }, data: { expiresAt: input.expiresAt } });
        await tx.agentJob.update({ where: { id: lease.task.agentJobId }, data: { phase: input.phase, progressDone: input.done, progressTotal: input.total } });
        await appendEvent(tx, taskId, 'progress', { phase: input.phase, done: input.done, total: input.total, ...(input.data ?? {}) }, input.requestId);
        return lease.task;
      });
    },
    async finishTask(taskId: string, tokenHash: string, input: { installationId: string; requestId: string;
      status: TerminalOutcome['status']; result?: Record<string, unknown>; errorCode?: string }) {
      return prisma.$transaction(async (tx) => {
        const task = await lockTask(tx, taskId);
        const replay = await tx.taskEvent.findUnique({ where: { requestId: input.requestId } });
        if (replay?.taskId === taskId && replay.type === 'terminal') return task;
        if (replay) throw conflict('Task already concluded with another request', 'remote_task_terminal');
        if (task.status === 'CANCELLED') throw conflict('Task was cancelled', 'remote_task_cancelled');
        if (TERMINAL_TASK_STATUSES.includes(task.status as typeof TERMINAL_TASK_STATUSES[number])) {
          throw conflict('Task already concluded with another request', 'remote_task_terminal');
        }
        const lease = await tx.taskLease.findFirst({ where: { taskId, installationId: input.installationId, tokenHash, releasedAt: null,
          expiresAt: { gt: new Date() } } });
        if (!lease) return null;
        await finishAgentJob(tx, task.agentJobId, null, { status: input.status, result: input.result,
          errorCode: input.status === 'FAILED' ? input.errorCode ?? 'remote_task_failed' : undefined });
        const finished = await tx.remoteAgentTask.update({ where: { id: taskId }, data: { status: input.status, finishedAt: new Date() } });
        await tx.taskLease.updateMany({ where: { taskId, releasedAt: null }, data: { releasedAt: new Date() } });
        await appendEvent(tx, taskId, 'terminal', { status: input.status }, input.requestId);
        return finished;
      });
    },
    cancelTask(id: string, reason: 'user_cancelled' | 'runner_revoked') {
      return prisma.$transaction((tx) => cancelTaskInTransaction(tx, id, reason));
    },
  };
}

export type RemoteRunnerRepository = ReturnType<typeof createRemoteRunnerRepository>;
