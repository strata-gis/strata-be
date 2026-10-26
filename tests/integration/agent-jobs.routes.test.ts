import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasForbiddenGisContent } from '../../src/core/privacy.js';
import { createAgentJobsHarness, type AgentJobsHarness } from './agent-jobs.fixture.js';

let h: AgentJobsHarness;
const auth = () => ({ authorization: `Bearer ${h.token}` });
const taskAuth = () => ({ 'x-strata-task-secret': h.config.TASK_HANDLER_SECRET });

async function start(word: string, key: string, extra: Record<string, unknown> = {}) {
  return h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': key },
    payload: { agentId: 'echo_graph', input: { word, ...extra }, maxCredits: 5, context: { workspaceId: h.workspaceId } } });
}

async function job(id: string) {
  return (await h.app.inject({ method: 'GET', url: `/v1/agent-jobs/${id}`, headers: auth() })).json();
}

async function ledger(jobId: string) {
  return h.prisma.creditLedger.findMany({ where: { refType: 'agent_job', refId: jobId }, orderBy: { createdAt: 'asc' } });
}

beforeAll(async () => { h = await createAgentJobsHarness('agent-jobs@example.com'); });
afterAll(async () => { await h?.app.close(); await h?.prisma.$disconnect(); });

describe('agent jobs engine', () => {
  it('lists definitions and quotes the maximum spend', async () => {
    const definitions = await h.app.inject({ method: 'GET', url: '/v1/agent-definitions', headers: auth() });
    expect(definitions.statusCode).toBe(200);
    expect(definitions.json().items).toEqual([expect.objectContaining({ id: 'echo_graph', maxCredits: 5 })]);
    const quote = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs/quote', headers: auth(), payload: { agentId: 'echo_graph', input: { word: 'x' } } });
    expect(quote.json()).toMatchObject({ maxCredits: 5, breakdown: { flat: 1, llm: 4 }, gates: ['confirm'], affordable: true });
  });

  it('starts idempotently and refuses bad requests with stable codes', async () => {
    const first = await start('alpha', 'key-alpha');
    expect(first.statusCode).toBe(202);
    expect(first.json()).toMatchObject({ status: 'queued', replayed: false, budget: { maxCredits: 5, reservedCredits: 5 } });
    const replay = await start('alpha', 'key-alpha');
    expect(replay.json()).toMatchObject({ id: first.json().id, replayed: true });
    expect((await start('other', 'key-alpha')).json()).toMatchObject({ error: 'idempotency_conflict', statusCode: 409 });
    const low = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { ...auth(), 'idempotency-key': 'key-low' },
      payload: { agentId: 'echo_graph', input: { word: 'x' }, maxCredits: 2, context: { workspaceId: h.workspaceId } } });
    expect(low.statusCode).toBe(400);
    expect(low.json().error).toBe('max_credits_too_low');
    const invalid = await start('', 'key-invalid');
    expect(invalid.json().error).toBe('agent_input_invalid');
    await h.taskQueue.drain(h.app);
    expect((await job(first.json().id)).status).toBe('succeeded');
  });

  it('stops at the gate, resumes after approval and debits once within the budget', async () => {
    const created = (await start('bravo', 'key-bravo', { gate: true })).json();
    await h.taskQueue.drain(h.app);
    const waiting = await job(created.id);
    expect(waiting).toMatchObject({ status: 'awaiting_approval', approval: { gate: 'confirm', question: 'Summarize BRAVO?' } });
    const events = (await h.app.inject({ method: 'GET', url: `/v1/agent-jobs/${created.id}/events?after_seq=0`, headers: auth() })).json();
    expect(events.events.map((event: { type: string }) => event.type)).toContain('approval_required');
    expect(events.nextAfterSeq).toBe(waiting.lastSeq);

    const wrongGate = await h.app.inject({ method: 'POST', url: `/v1/agent-jobs/${created.id}/approve`, headers: auth(),
      payload: { gate: 'other', decision: 'approve', motivation: 'Wrong gate test', diff: {} } });
    expect(wrongGate.json().error).toBe('agent_job_not_awaiting_approval');
    const approved = await h.app.inject({ method: 'POST', url: `/v1/agent-jobs/${created.id}/approve`, headers: auth(),
      payload: { gate: 'confirm', decision: 'approve', motivation: 'Reviewed integration proposal', diff: { summary: 'accepted' } } });
    expect(approved.json().status).toBe('queued');
    expect(await h.prisma.agentJobReview.count({ where: { jobId: created.id } })).toBe(1);
    expect(await h.prisma.expertDecision.count({ where: { jobId: created.id } })).toBe(1);
    const reviews = await h.app.inject({ method: 'GET', url: `/v1/agent-jobs/${created.id}/reviews`, headers: auth() });
    expect(reviews.json().items).toEqual([expect.objectContaining({ decision: 'approve', reviewerRole: 'owner',
      motivation: 'Reviewed integration proposal' })]);
    await h.taskQueue.drain(h.app);
    const done = await job(created.id);
    expect(done).toMatchObject({ status: 'succeeded', terminal: true, budget: { maxCredits: 5, spentCredits: 2, reservedCredits: 0 } });

    const entries = await ledger(created.id);
    expect(entries.filter((entry) => entry.type === 'DEBIT').map((entry) => entry.amount)).toEqual([-2]);
    const hold = await h.prisma.creditHold.findFirstOrThrow({ where: { refType: 'agent_job', refId: created.id } });
    expect(hold.status).toBe('SETTLED');

    const result = (await h.app.inject({ method: 'GET', url: `/v1/agent-jobs/${created.id}/result`, headers: auth() })).json();
    expect(result).toMatchObject({ status: 'succeeded', summary: 'ECHO done', provenance: { sourceId: 'agent:echo_graph' } });
    const report = result.artifacts.find((artifact: { name: string }) => artifact.name === 'report.html');
    const url = new URL(report.downloadUrl);
    const download = await h.app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
    expect(download.statusCode).toBe(200);
    expect(createHash('sha256').update(download.rawPayload).digest('hex')).toBe(report.sha256);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('cancels an idle job without charging and rejects a gate', async () => {
    const queued = (await start('charlie', 'key-charlie')).json();
    const cancelled = await h.app.inject({ method: 'POST', url: `/v1/agent-jobs/${queued.id}/cancel`, headers: auth() });
    expect(cancelled.json()).toMatchObject({ status: 'cancelled', error: { code: 'agent_job_cancelled' } });
    await h.taskQueue.drain(h.app);
    expect((await ledger(queued.id)).filter((entry) => entry.type === 'DEBIT').map((entry) => Math.abs(entry.amount))).toEqual([0]);

    const gated = (await start('delta', 'key-delta', { gate: true })).json();
    await h.taskQueue.drain(h.app);
    const rejected = await h.app.inject({ method: 'POST', url: `/v1/agent-jobs/${gated.id}/approve`, headers: auth(),
      payload: { gate: 'confirm', decision: 'reject', motivation: 'Proposal needs correction', diff: { rejected: true } } });
    expect(rejected.json()).toMatchObject({ status: 'cancelled', error: { code: 'agent_job_rejected' }, budget: { spentCredits: 1 } });
  });

  it('recovers a job whose worker died without re-running finished nodes or charging twice', async () => {
    let release = () => undefined as void;
    h.controls.step1 = 0; h.controls.step2 = 0;
    h.controls.hang = { wait: new Promise<void>((resolve) => { release = resolve; }), release: () => release() };
    const created = (await start('echo', 'key-crash')).json();
    const firstDrain = h.taskQueue.drain(h.app);
    for (let i = 0; i < 50 && h.controls.step2 === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.controls.step2).toBe(1);
    // The worker "dies": its lease runs out while it is stuck in step2.
    await h.prisma.agentJob.update({ where: { id: created.id }, data: { leaseUntil: new Date(Date.now() - 1000) } });
    await h.app.inject({ method: 'POST', url: '/internal/tasks/agent-jobs-reconcile', headers: taskAuth(), payload: {} });
    h.controls.hang.release();
    await firstDrain;
    await h.taskQueue.drain(h.app);
    h.controls.hang = undefined;

    expect(await job(created.id)).toMatchObject({ status: 'succeeded', budget: { spentCredits: 2 } });
    expect(h.controls.step1).toBe(1);
    expect(h.controls.step2).toBe(2);
    expect((await ledger(created.id)).filter((entry) => entry.type === 'DEBIT').map((entry) => entry.amount)).toEqual([-2]);
  });

  it('expires an approval that nobody answers and returns the unused budget', async () => {
    const created = (await start('foxtrot', 'key-expire', { gate: true })).json();
    await h.taskQueue.drain(h.app);
    await h.prisma.agentJob.update({ where: { id: created.id }, data: { approvalExpiresAt: new Date(Date.now() - 1000) } });
    await h.app.inject({ method: 'POST', url: '/internal/tasks/agent-jobs-reconcile', headers: taskAuth(), payload: {} });
    expect(await job(created.id)).toMatchObject({ status: 'expired', error: { code: 'agent_job_approval_expired' }, budget: { reservedCredits: 0 } });
    const hold = await h.prisma.creditHold.findFirstOrThrow({ where: { refType: 'agent_job', refId: created.id } });
    expect(hold.status).toBe('SETTLED');
  });

  it('answers event polls immediately for finished jobs and pages the job list', async () => {
    const list = (await h.app.inject({ method: 'GET', url: `/v1/agent-jobs?workspaceId=${h.workspaceId}&status=terminal&limit=2`, headers: auth() })).json();
    expect(list.items).toHaveLength(2);
    expect(list.nextCursor).toEqual(expect.any(String));
    const finished = list.items[0];
    const startedAt = Date.now();
    const events = (await h.app.inject({ method: 'GET', url: `/v1/agent-jobs/${finished.id}/events?after_seq=${finished.lastSeq}&wait_seconds=10`, headers: auth() })).json();
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(events).toMatchObject({ terminal: true, events: [], nextAfterSeq: finished.lastSeq });
  });

  it('documents every agent-jobs endpoint in the OpenAPI contract', async () => {
    const paths = Object.keys((await h.app.inject({ method: 'GET', url: '/docs/json' })).json().paths);
    for (const path of ['/v1/agent-definitions', '/v1/agent-jobs', '/v1/agent-jobs/quote', '/v1/agent-jobs/{id}', '/v1/agent-jobs/{id}/events',
      '/v1/agent-jobs/{id}/result', '/v1/agent-jobs/{id}/cancel', '/v1/agent-jobs/{id}/approve']) {
      expect(paths).toContain(path);
    }
  });

  it('keeps job rows metadata-only and never stores model text in the database', async () => {
    const [jobs, operations, events] = await Promise.all([h.prisma.agentJob.findMany(), h.prisma.agentJobOperation.findMany(), h.prisma.agentJobEvent.findMany()]);
    for (const row of [...jobs.map((job) => [job.input, job.result]), ...operations.map((op) => [op.output]), ...events.map((event) => [event.data])]) {
      expect(hasForbiddenGisContent(row)).toBe(false);
    }
    expect(JSON.stringify(operations.map((op) => op.output))).not.toContain('ECHO done');
  });
});
