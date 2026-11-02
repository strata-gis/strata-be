import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentJobsHarness, type AgentJobsHarness } from './agent-jobs.fixture.js';

let h: AgentJobsHarness;
let sequence = 0;
const auth = () => ({ authorization: `Bearer ${h.token}` });

interface RunnerFixture {
  deviceId: string;
  installationId: string;
  credential: string;
  headers: { authorization: string };
}

interface TaskFixture {
  jobId: string;
  taskId: string;
  leaseToken?: string;
}

async function pairRunner(): Promise<RunnerFixture> {
  const suffix = ++sequence;
  const pairing = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/pairing-codes', headers: auth(),
    payload: { workspaceId: h.workspaceId, name: `Runner ${suffix}` } });
  expect(pairing.statusCode).toBe(200);
  const pair = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/pair', payload: { code: pairing.json().code,
    platform: 'macos-arm64', version: '0.1.0', machineName: `test-${suffix}`, capabilities: [{ name: 'project.inspect' }] } });
  expect(pair.statusCode).toBe(200);
  return { ...pair.json(), headers: { authorization: `Bearer ${pair.json().credential}` } };
}

async function createTask(runner: RunnerFixture, options: { claim?: boolean; suffix?: string } = {}): Promise<TaskFixture> {
  const suffix = options.suffix ?? String(++sequence);
  const job = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': `job-${suffix}` },
    payload: { agentId: 'echo_graph', executorKind: 'DEVICE', input: { word: 'inspect' }, maxCredits: 5,
      context: { workspaceId: h.workspaceId } } });
  expect(job.statusCode).toBe(202);
  const task = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks',
    headers: { ...auth(), 'idempotency-key': `task-${suffix}` }, payload: { workspaceId: h.workspaceId,
      agentJobId: job.json().id, deviceId: runner.deviceId, capability: 'project.inspect',
      projectFingerprint: `synthetic-${suffix}`, payload: { mode: 'read_only' } } });
  expect(task.statusCode).toBe(202);
  if (options.claim === false) return { jobId: job.json().id, taskId: task.json().id };
  const claim = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks/claim', headers: runner.headers,
    payload: { installationId: runner.installationId } });
  expect(claim.statusCode).toBe(200);
  expect(claim.json().task).toMatchObject({ id: task.json().id, status: 'RUNNING' });
  return { jobId: job.json().id, taskId: task.json().id, leaseToken: claim.json().task.leaseToken };
}

function resultPayload(runner: RunnerFixture, task: TaskFixture, requestId: string) {
  return { installationId: runner.installationId, leaseToken: task.leaseToken!, requestId,
    status: 'SUCCEEDED' as const, result: { checks: 3 } };
}

async function terminalState(task: TaskFixture) {
  const [job, remoteTask, leases, jobEvents, taskEvents] = await Promise.all([
    h.prisma.agentJob.findUniqueOrThrow({ where: { id: task.jobId }, include: { creditHold: true } }),
    h.prisma.remoteAgentTask.findUniqueOrThrow({ where: { id: task.taskId } }),
    h.prisma.taskLease.findMany({ where: { taskId: task.taskId } }),
    h.prisma.agentJobEvent.count({ where: { jobId: task.jobId, type: 'terminal' } }),
    h.prisma.taskEvent.count({ where: { taskId: task.taskId, type: 'terminal' } }),
  ]);
  return { job, remoteTask, leases, jobEvents, taskEvents };
}

beforeAll(async () => {
  h = await createAgentJobsHarness('remote-runner@example.com', { REMOTE_RUNNER_ENABLED: true });
});
afterAll(async () => { await h?.app.close(); await h?.prisma.$disconnect(); });

describe('remote runner terminal consistency', () => {
  it('finishes task and job atomically and replays the same result once', async () => {
    const runner = await pairRunner();
    const task = await createTask(runner);
    const payload = resultPayload(runner, task, `result-${sequence}`);
    const url = `/v1/remote-runner/tasks/${task.taskId}/result`;
    expect((await h.app.inject({ method: 'POST', url, headers: runner.headers, payload })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'POST', url, headers: runner.headers, payload })).statusCode).toBe(200);

    const state = await terminalState(task);
    expect(state.job).toMatchObject({ status: 'SUCCEEDED', result: { checks: 3 }, creditHold: { status: 'SETTLED' } });
    expect(state.remoteTask.status).toBe('SUCCEEDED');
    expect(state.leases).toHaveLength(1);
    expect(state.leases[0].releasedAt).not.toBeNull();
    expect({ jobEvents: state.jobEvents, taskEvents: state.taskEvents }).toEqual({ jobEvents: 1, taskEvents: 1 });

    const different = await h.app.inject({ method: 'POST', url, headers: runner.headers,
      payload: { ...payload, requestId: `different-${sequence}` } });
    expect(different.statusCode).toBe(409);
    expect(different.json().error).toBe('remote_task_terminal');
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/cancel`, headers: auth() })).statusCode).toBe(200);
    const afterCancel = await terminalState(task);
    expect([afterCancel.job.status, afterCancel.remoteTask.status]).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect({ jobEvents: afterCancel.jobEvents, taskEvents: afterCancel.taskEvents }).toEqual({ jobEvents: 1, taskEvents: 1 });
  });

  it('cancels queued and running tasks atomically and rejects a late result', async () => {
    const runner = await pairRunner();
    const queued = await createTask(runner, { claim: false });
    const queuedUrl = `/v1/remote-runner/tasks/${queued.taskId}/cancel`;
    expect((await h.app.inject({ method: 'POST', url: queuedUrl, headers: auth() })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'POST', url: queuedUrl, headers: auth() })).statusCode).toBe(200);
    const queuedState = await terminalState(queued);
    expect([queuedState.job.status, queuedState.remoteTask.status]).toEqual(['CANCELLED', 'CANCELLED']);
    expect({ jobEvents: queuedState.jobEvents, taskEvents: queuedState.taskEvents }).toEqual({ jobEvents: 1, taskEvents: 1 });

    const running = await createTask(runner);
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${running.taskId}/cancel`, headers: auth() })).statusCode).toBe(200);
    const late = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${running.taskId}/result`, headers: runner.headers,
      payload: resultPayload(runner, running, `late-result-${sequence}`) });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('remote_task_cancelled');
    const runningState = await terminalState(running);
    expect([runningState.job.status, runningState.remoteTask.status]).toEqual(['CANCELLED', 'CANCELLED']);
    expect(runningState.leases[0].releasedAt).not.toBeNull();
  });

  it('rejects invalid leases and forbidden results without partial state', async () => {
    const runner = await pairRunner();
    const invalid = await createTask(runner);
    const invalidResponse = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${invalid.taskId}/result`, headers: runner.headers,
      payload: { ...resultPayload(runner, invalid, `invalid-result-${sequence}`), leaseToken: 'lease_counterfeit_token_long_enough' } });
    expect(invalidResponse.statusCode).toBe(409);
    expect(invalidResponse.json().error).toBe('task_lease_lost');
    let state = await terminalState(invalid);
    expect([state.job.status, state.remoteTask.status, state.job.creditHold?.status]).toEqual(['RUNNING', 'RUNNING', 'OPEN']);
    expect({ jobEvents: state.jobEvents, taskEvents: state.taskEvents }).toEqual({ jobEvents: 0, taskEvents: 0 });

    await h.prisma.taskLease.updateMany({ where: { taskId: invalid.taskId }, data: { expiresAt: new Date(0) } });
    const expired = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${invalid.taskId}/result`, headers: runner.headers,
      payload: resultPayload(runner, invalid, `expired-result-${sequence}`) });
    expect(expired.statusCode).toBe(409);
    expect(expired.json().error).toBe('task_lease_lost');
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${invalid.taskId}/cancel`, headers: auth() })).statusCode).toBe(200);

    const forbidden = await createTask(runner);
    const rejected = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${forbidden.taskId}/result`, headers: runner.headers,
      payload: { ...resultPayload(runner, forbidden, `forbidden-result-${sequence}`), result: { geometry: 'POINT(0 0)' } } });
    expect(rejected.statusCode).toBe(500);
    expect(rejected.json().error).toBe('agent_job_privacy_violation');
    state = await terminalState(forbidden);
    expect([state.job.status, state.remoteTask.status, state.job.creditHold?.status]).toEqual(['RUNNING', 'RUNNING', 'OPEN']);
    expect(state.leases[0].releasedAt).toBeNull();
    expect({ jobEvents: state.jobEvents, taskEvents: state.taskEvents }).toEqual({ jobEvents: 0, taskEvents: 0 });
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${forbidden.taskId}/cancel`, headers: auth() })).statusCode).toBe(200);
  });

  it('keeps task and job concordant when cancel and result race', async () => {
    const runner = await pairRunner();
    const task = await createTask(runner);
    const [cancel, result] = await Promise.all([
      h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/cancel`, headers: auth() }),
      h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/result`, headers: runner.headers,
        payload: resultPayload(runner, task, `race-result-${sequence}`) }),
    ]);
    expect(cancel.statusCode).toBe(200);
    expect([200, 409]).toContain(result.statusCode);
    const state = await terminalState(task);
    expect(state.job.status).toBe(state.remoteTask.status);
    expect(['SUCCEEDED', 'CANCELLED']).toContain(state.job.status);
    expect({ jobEvents: state.jobEvents, taskEvents: state.taskEvents }).toEqual({ jobEvents: 1, taskEvents: 1 });
  });

  it('rolls back job, task, lease, hold, and events when the transaction fails', async () => {
    const runner = await pairRunner();
    const task = await createTask(runner);
    const current = await h.prisma.remoteAgentTask.findUniqueOrThrow({ where: { id: task.taskId } });
    const injected = await h.prisma.taskEvent.create({ data: { taskId: task.taskId, seq: current.eventSeq + 1,
      type: 'injected_failure', data: {} } });

    const failed = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/result`, headers: runner.headers,
      payload: resultPayload(runner, task, `rollback-result-${sequence}`) });
    expect(failed.statusCode).toBe(500);
    const state = await terminalState(task);
    expect([state.job.status, state.remoteTask.status, state.job.creditHold?.status]).toEqual(['RUNNING', 'RUNNING', 'OPEN']);
    expect(state.leases[0].releasedAt).toBeNull();
    expect({ jobEvents: state.jobEvents, taskEvents: state.taskEvents }).toEqual({ jobEvents: 0, taskEvents: 0 });

    await h.prisma.taskEvent.delete({ where: { id: injected.id } });
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/cancel`, headers: auth() })).statusCode).toBe(200);
  });

  it('revokes a device and cancels its running task in the same transaction', async () => {
    const runner = await pairRunner();
    const task = await createTask(runner);
    const revoked = await h.app.inject({ method: 'DELETE', url: `/v1/remote-runner/devices/${runner.deviceId}`, headers: auth() });
    expect(revoked.statusCode).toBe(200);
    const late = await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.taskId}/result`, headers: runner.headers,
      payload: resultPayload(runner, task, `revoked-result-${sequence}`) });
    expect(late.statusCode).toBe(401);
    const state = await terminalState(task);
    expect([state.job.status, state.remoteTask.status]).toEqual(['CANCELLED', 'CANCELLED']);
    expect(state.leases[0].releasedAt).not.toBeNull();
    const event = await h.prisma.taskEvent.findFirstOrThrow({ where: { taskId: task.taskId, type: 'terminal' } });
    expect(event.data).toMatchObject({ reason: 'runner_revoked' });
  });
});

describe('remote runner workspace and privacy boundaries', () => {
  it('fails closed across workspaces and rejects GIS-bearing task payloads', async () => {
    const runner = await pairRunner();
    const user = await h.prisma.user.findUniqueOrThrow({ where: { email: 'remote-runner@example.com' } });
    const other = await h.prisma.workspace.create({ data: { ownerId: user.id, fingerprint: `other-${sequence}`, name: 'Other' } });
    const job = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': `cross-job-${sequence}` },
      payload: { agentId: 'echo_graph', executorKind: 'DEVICE', input: { word: 'inspect' }, maxCredits: 5,
        context: { workspaceId: other.id } } });
    const cross = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks',
      headers: { ...auth(), 'idempotency-key': `cross-task-${sequence}` }, payload: { workspaceId: other.id,
        agentJobId: job.json().id, deviceId: runner.deviceId, capability: 'project.inspect',
        projectFingerprint: 'synthetic', payload: { mode: 'read_only' } } });
    expect(cross.statusCode).toBe(404);

    const ownJob = await createTask(runner, { claim: false });
    const forbidden = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks',
      headers: { ...auth(), 'idempotency-key': `geometry-${sequence}` }, payload: { workspaceId: h.workspaceId,
        agentJobId: ownJob.jobId, deviceId: runner.deviceId, capability: 'project.inspect',
        projectFingerprint: 'synthetic', payload: { geometry: 'POINT(0 0)' } } });
    expect(forbidden.statusCode).toBe(400);
    expect(forbidden.json().error).toBe('remote_task_payload_forbidden');
  });
});
