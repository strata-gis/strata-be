import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoAreaReportDefinition } from '../../src/modules/agent-jobs/agents/demo-area-report/definition.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createAgentJobsHarness, type AgentJobsHarness } from './agent-jobs.fixture.js';

// Writes a summary that passes the agent's checks from the facts it was given (no network).
const factsProvider: GatewayProviderAdapter = {
  async complete(input) {
    const last = input.messages.findLast((message) => message.role === 'user');
    const text = typeof last?.content === 'string' ? last.content : '';
    const facts = JSON.parse(text.slice(text.indexOf('{'))) as { areaKm2: number; municipalities: Array<{ id: string; name: string }> };
    const first = facts.municipalities[0];
    const summary = { summary: `L'area misura ${facts.areaKm2} km² e comprende ${first?.name ?? 'nessun comune'} [${first?.id ?? 'E1'}].`, citations: first ? [first.id] : [] };
    return { text: JSON.stringify(summary), provider: 'fake-provider', model: input.model, usage: { input_tokens: 400, output_tokens: 60 } };
  },
};

let h: AgentJobsHarness;
const seen = new Map<string, number>();
const outputs: Array<Record<string, unknown>> = [];

/** Calls a tool exactly like Strata Desktop: managed context in the body, Idempotency-Key on mutating calls. */
async function call(name: string, args: Record<string, unknown>, idempotencyKey?: string) {
  const fingerprint = `${name}:${JSON.stringify(args)}`;
  seen.set(fingerprint, (seen.get(fingerprint) ?? 0) + 1);
  expect(seen.get(fingerprint)).toBeLessThanOrEqual(3); // the desktop stops a turn on the 4th identical call
  const res = await h.app.inject({ method: 'POST', url: '/v1/tools/mcp-call',
    headers: { authorization: `Bearer ${h.token}`, ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
    payload: { name: `mcp__strata-agents__${name}`, arguments: args, agent_mode: 'auto_edit',
      agentClientSessionId: 'desktop-session-1', workspaceId: h.workspaceId } });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { output: string; creditsCharged: number };
  expect(body.creditsCharged).toBe(0);
  const wrapped = body.output;
  const output = JSON.parse(wrapped.slice(wrapped.indexOf('\n') + 1, wrapped.lastIndexOf('\n'))) as Record<string, unknown>;
  expect(Array.isArray(output)).toBe(false);
  expect(output.status).not.toBe('error');
  outputs.push(output);
  return output;
}

beforeAll(async () => {
  h = await createAgentJobsHarness('agent-chat@example.com', {}, { definitions: () => [demoAreaReportDefinition], provider: factsProvider });
});
afterAll(async () => { await h?.app.close(); await h?.prisma.$disconnect(); });

describe('agent jobs through the desktop chat (MCP)', () => {
  it('advertises start as mutating and follow-up tools as read-only in the managed policy', async () => {
    const policy = (await h.app.inject({ method: 'GET', url: '/v1/agents/policy', headers: { authorization: `Bearer ${h.token}` } })).json();
    const tools = new Map<string, boolean>(policy.mcpTools.map((item: { name: string; mutating: boolean }) => [item.name, item.mutating]));
    expect(tools.get('mcp__strata-agents__demo_area_report_start')).toBe(true);
    expect(tools.get('mcp__strata-agents__agent_job_approve')).toBe(true);
    expect(tools.get('mcp__strata-agents__agent_job_status')).toBe(false);
    expect(tools.get('mcp__strata-agents__agent_job_result')).toBe(false);
    expect(policy.toolCatalogVersion).toBe(12);
  });

  it('starts, follows, approves and collects a job the way the model would', async () => {
    const key = `strata-call_1-${'a'.repeat(24)}`;
    const args = { bbox: [9.18, 45.46, 9.2, 45.48], title: 'Centro', max_credits: 5 };
    const started = await call('demo_area_report_start', args, key);
    expect(started).toMatchObject({ status: 'queued', terminal: false, budget: { max_credits: 5 } });
    const again = await call('demo_area_report_start', args, key);
    expect(again.job_id).toBe(started.job_id);

    const low = await call('demo_area_report_start', { ...args, max_credits: 2 }, `strata-call_2-${'b'.repeat(24)}`);
    expect(low).toMatchObject({ status: 'rejected', reason: 'max_credits_too_low', required_max_credits: 5 });

    await h.taskQueue.drain(h.app);
    let next = started.next as { tool: string; args: Record<string, unknown> };
    let status = await call('agent_job_status', { ...next.args, wait_seconds: 0 });
    expect(status).toMatchObject({ status: 'awaiting_approval', approval: { gate: 'confirm_summary' } });
    const approval = status.approval as { approve_with: { args: Record<string, unknown> }; question: string };
    expect(approval.question).toContain('km²');

    const approved = await call('agent_job_approve', approval.approve_with.args, `strata-call_3-${'c'.repeat(24)}`);
    expect(approved.status).toBe('queued');
    await h.taskQueue.drain(h.app);

    next = status.next as typeof next;
    status = await call('agent_job_status', { ...next.args, wait_seconds: 0 });
    expect(status).toMatchObject({ status: 'succeeded', terminal: true });
    const result = status.result as { files: Array<{ name: string; url: string; sha256: string }>; summary: string; citations: unknown[] };
    expect(result.summary).toContain('[E1]');
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.files.map((file) => file.name).sort()).toEqual(['decision-case.json', 'layers.geojson', 'report.html', 'result.json']);

    const layer = result.files.find((file) => file.name === 'layers.geojson')!;
    const url = new URL(layer.url);
    const download = await h.app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
    expect(createHash('sha256').update(download.rawPayload).digest('hex')).toBe(layer.sha256);
    expect(JSON.parse(download.body).features[0].properties.kind).toBe('aoi');

    const fresh = await call('agent_job_result', { job_id: started.job_id });
    expect(fresh).toMatchObject({ status: 'succeeded', terminal: true });

    const debits = await h.prisma.creditLedger.findMany({ where: { refType: 'agent_job', refId: String(started.job_id), type: 'DEBIT' } });
    expect(debits).toHaveLength(1);
    expect(Math.abs(debits[0]!.amount)).toBeGreaterThanOrEqual(2);
    expect(Math.abs(debits[0]!.amount)).toBeLessThanOrEqual(5);
  });

  it('finds jobs after an uncertain start and never answers read tools with errors', async () => {
    const list = await call('agent_job_list', { active_only: false });
    expect((list.jobs as unknown[]).length).toBe(1);
    expect(await call('agent_job_status', { job_id: 'missing', after_seq: 0, poll: 1, wait_seconds: 0 })).toMatchObject({ status: 'not_found', terminal: true });
    for (const output of outputs) {
      expect(JSON.stringify(output).length).toBeLessThan(output.result || output.files ? 8000 : 4000);
    }
  });
});
