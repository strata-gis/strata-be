import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createScreeningVincoliDefinition } from '../../src/modules/agent-jobs/agents/screening-vincoli/definition.js';
import type { ThemeAcquisition } from '../../src/modules/agent-jobs/agents/screening-vincoli/acquire.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createAgentJobsHarness, type AgentJobsHarness } from './agent-jobs.fixture.js';

const hasGdal = (() => { try { execFileSync('ogr2ogr', ['--version']); return true; } catch { return false; } })();

// Fake services: a flood zone covering part of the area, one service down. No real data.
const acquirer = { acquire: vi.fn(async (theme: { id: string }, area: { utmPolygons: number[][][][] }): Promise<ThemeAcquisition> => {
  const base = { themeId: theme.id, status: 'ok' as const, features: [], truncated: false, emptyVerified: true, retrievedAt: '2026-10-20T00:00:00.000Z' };
  if (theme.id === 'vincoli_paesaggistici') return { ...base, status: 'failed', emptyVerified: false, error: 'timeout' };
  if (theme.id !== 'pgra_alluvioni') return base;
  const [x, y] = area.utmPolygons[0]![0]![0]!;
  return { ...base, features: [{ type: 'Feature', properties: { theme: 'pgra_alluvioni', class_key: 'H', redistribute: true },
    geometry: { type: 'Polygon', coordinates: [[[x!, y!], [x! + 100, y!], [x! + 100, y! + 100], [x!, y! + 100], [x!, y!]]] } }] };
}) };

// Cites the first section; numbers taken from the facts so the checks pass.
const provider: GatewayProviderAdapter = {
  async complete(input) {
    const last = input.messages.findLast((message) => message.role === 'user');
    const text = typeof last?.content === 'string' ? last.content : '';
    const facts = JSON.parse(text.slice(text.indexOf('{'))) as { sections: Array<{ id: string; title: string }> };
    const reply = { summary: `Prima verifica: aree allagabili presenti [${facts.sections[0]!.id}]; vincoli paesaggistici da verificare [S6].`, citations: [facts.sections[0]!.id, 'S6'] };
    return { text: JSON.stringify(reply), provider: 'fake-provider', model: input.model, usage: { input_tokens: 500, output_tokens: 80 } };
  },
};

let h: AgentJobsHarness;
beforeAll(async () => {
  h = await createAgentJobsHarness('agent-screening@example.com', {}, {
    definitions: () => [createScreeningVincoliDefinition({ acquirer: acquirer as never, cadastre: { findSheet: vi.fn(), findParcel: vi.fn() } as never })],
    provider,
  });
});
afterAll(async () => { await h?.app.close(); await h?.prisma.$disconnect(); });

describe.skipIf(!hasGdal)('screening vincoli through the chat tools', () => {
  it('runs a bbox screening end to end and reports an unavailable service as unknown', async () => {
    const call = async (name: string, args: Record<string, unknown>, key?: string) => {
      const res = await h.app.inject({ method: 'POST', url: '/v1/tools/mcp-call', headers: { authorization: `Bearer ${h.token}`, ...(key ? { 'idempotency-key': key } : {}) },
        payload: { name: `mcp__strata-agents__${name}`, arguments: args, agent_mode: 'auto_edit', workspaceId: h.workspaceId } });
      const wrapped = res.json().output as string;
      return JSON.parse(wrapped.slice(wrapped.indexOf('\n') + 1, wrapped.lastIndexOf('\n'))) as Record<string, unknown>;
    };
    const started = await call('screening_vincoli_start', { bbox: [9.18, 45.46, 9.183, 45.462], title: 'Area di prova', max_credits: 506 }, `strata-call_s1-${'d'.repeat(24)}`);
    expect(started).toMatchObject({ status: 'queued' });
    await h.taskQueue.drain(h.app);
    const status = await call('agent_job_status', { job_id: started.job_id, after_seq: 0, poll: 1, wait_seconds: 0 });
    expect(status).toMatchObject({ status: 'partial', terminal: true });
    const result = status.result as { summary: string; files: Array<{ name: string }>; metrics: { overall: string; unknownSections: number } };
    expect(result.metrics).toMatchObject({ overall: 'alta', unknownSections: 3 });
    expect(result.summary).toContain('[S1]');
    expect(result.files.map((file) => file.name).sort()).toEqual(['area.geojson', 'decision-case.json', 'layers.gpkg', 'report.html', 'result.json']);
    const job = await h.prisma.agentJob.findUniqueOrThrow({ where: { id: String(started.job_id) } });
    expect(job.spentCredits).toBeGreaterThanOrEqual(500);
    expect(job.spentCredits).toBeLessThanOrEqual(506);
  });

  it('refuses areas outside Lombardia before reserving credits', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/v1/agent-jobs', headers: { authorization: `Bearer ${h.token}`, 'idempotency-key': 'out-1' },
      payload: { agentId: 'screening_vincoli', input: { bbox: [12.3, 41.89, 12.31, 41.9] }, maxCredits: 506,
        context: { workspaceId: h.workspaceId } } });
    expect(res.json()).toMatchObject({ error: 'agent_input_out_of_region' });
  });
});
