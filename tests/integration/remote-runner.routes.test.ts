import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentJobsHarness, type AgentJobsHarness } from './agent-jobs.fixture.js';

let h: AgentJobsHarness;
const auth = () => ({ authorization: `Bearer ${h.token}` });

beforeAll(async () => {
  h = await createAgentJobsHarness('remote-runner@example.com', { REMOTE_RUNNER_ENABLED: true });
});
afterAll(async () => { await h?.app.close(); await h?.prisma.$disconnect(); });

describe('remote runner control plane', () => {
  it('pairs once, claims a device job, reports progress idempotently, and completes it', async () => {
    const pairing = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/pairing-codes', headers: auth(),
      payload: { workspaceId: h.workspaceId, name: 'Mac test runner' } });
    expect(pairing.statusCode).toBe(200);

    const pair = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/pair', payload: { code: pairing.json().code,
      platform: 'macos-arm64', version: '0.1.0', machineName: 'test-mac', capabilities: [{ name: 'project.inspect' }] } });
    expect(pair.statusCode).toBe(200);
    const runnerAuth = { authorization: `Bearer ${pair.json().credential}` };
    const replayPair = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/pair', payload: { code: pairing.json().code,
      platform: 'macos-arm64', version: '0.1.0', capabilities: [] } });
    expect(replayPair.statusCode).toBe(401);

    const job = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': 'device-job-1' },
      payload: { agentId: 'echo_graph', executorKind: 'DEVICE', input: { word: 'inspect' }, maxCredits: 5,
        context: { workspaceId: h.workspaceId } } });
    expect(job.statusCode).toBe(202);
    expect(job.json()).toMatchObject({ executorKind: 'device', status: 'queued' });
    expect(h.taskQueue.pendingCount()).toBe(0);

    const task = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks', headers: { ...auth(), 'idempotency-key': 'remote-task-1' },
      payload: { workspaceId: h.workspaceId, agentJobId: job.json().id, deviceId: pair.json().deviceId,
        capability: 'project.inspect', projectFingerprint: 'synthetic-project-v1', payload: { mode: 'read_only' } } });
    expect(task.statusCode).toBe(202);

    const claim = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks/claim', headers: runnerAuth,
      payload: { installationId: pair.json().installationId } });
    expect(claim.statusCode).toBe(200);
    expect(claim.json().task).toMatchObject({ id: task.json().id, status: 'RUNNING', payload: { mode: 'read_only' } });
    const leased = claim.json().task;

    const progressBody = { installationId: pair.json().installationId, leaseToken: leased.leaseToken, requestId: 'progress-request-1',
      phase: 'inspect', done: 1, total: 2, data: { crs: 'EPSG:6706' } };
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.json().id}/progress`, headers: runnerAuth,
      payload: progressBody })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.json().id}/progress`, headers: runnerAuth,
      payload: progressBody })).statusCode).toBe(200);
    expect(await h.prisma.taskEvent.count({ where: { taskId: task.json().id, requestId: 'progress-request-1' } })).toBe(1);
    const listed = await h.app.inject({ method: 'GET', url: `/v1/remote-runner/tasks?workspaceId=${h.workspaceId}`, headers: auth() });
    expect(listed.json().items).toEqual([expect.objectContaining({ id: task.json().id, status: 'RUNNING' })]);
    const detail = await h.app.inject({ method: 'GET', url: `/v1/remote-runner/tasks/${task.json().id}`, headers: auth() });
    expect(detail.json().events.map((event: { type: string }) => event.type)).toEqual(['created', 'claimed', 'progress']);

    const resultBody = { installationId: pair.json().installationId, leaseToken: leased.leaseToken, requestId: 'result-request-1',
      status: 'SUCCEEDED', result: { checks: 3 } };
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.json().id}/result`, headers: runnerAuth,
      payload: resultBody })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'POST', url: `/v1/remote-runner/tasks/${task.json().id}/result`, headers: runnerAuth,
      payload: resultBody })).statusCode).toBe(200);
    expect((await h.prisma.agentJob.findUniqueOrThrow({ where: { id: job.json().id } })).status).toBe('SUCCEEDED');
  });

  it('fails closed across workspaces and rejects GIS-bearing task payloads', async () => {
    const other = await h.prisma.workspace.create({ data: { ownerId: (await h.prisma.user.findUniqueOrThrow({ where: {
      email: 'remote-runner@example.com' } })).id, fingerprint: 'other-runner-workspace', name: 'Other' } });
    const devices = await h.app.inject({ method: 'GET', url: `/v1/remote-runner/devices?workspaceId=${h.workspaceId}`, headers: auth() });
    const deviceId = devices.json().items[0].id;
    const job = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': 'device-job-2' },
      payload: { agentId: 'echo_graph', executorKind: 'DEVICE', input: { word: 'inspect' }, maxCredits: 5,
        context: { workspaceId: other.id } } });
    const cross = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks', headers: { ...auth(), 'idempotency-key': 'cross-task' },
      payload: { workspaceId: other.id, agentJobId: job.json().id, deviceId, capability: 'project.inspect',
        projectFingerprint: 'synthetic', payload: { mode: 'read_only' } } });
    expect(cross.statusCode).toBe(404);

    const forbiddenPayload = await h.app.inject({ method: 'POST', url: '/v1/remote-runner/tasks',
      headers: { ...auth(), 'idempotency-key': 'geometry-task' }, payload: { workspaceId: h.workspaceId,
        agentJobId: (await h.prisma.agentJob.findFirstOrThrow({ where: { workspaceId: h.workspaceId } })).id, deviceId,
        capability: 'project.inspect', projectFingerprint: 'synthetic', payload: { geometry: 'POINT(0 0)' } } });
    expect(forbiddenPayload.statusCode).toBe(400);
    expect(forbiddenPayload.json().error).toBe('remote_task_payload_forbidden');
  });
});
