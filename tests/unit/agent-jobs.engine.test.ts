import { describe, expect, it, vi } from 'vitest';
import { Type } from 'typebox';
import { createAppError } from '../../src/core/errors.js';
import { createConfig } from '../../src/core/config.js';
import { invokeStructured, parseJsonObject } from '../../src/modules/agent-jobs/ai/structured-output.js';
import { createOperationJournal, isRetryableJobError } from '../../src/modules/agent-jobs/agent-jobs.operation.js';
import { assertMetadataOnly, shouldSpill } from '../../src/modules/agent-jobs/agent-jobs.privacy.js';
import { createAgentRegistry } from '../../src/modules/agent-jobs/agent-jobs.registry.js';
import type { AgentDefinition } from '../../src/modules/agent-jobs/agent-jobs.types.js';

const testEnv = { NODE_ENV: 'test', DATABASE_URL: 'postgresql://x', DIRECT_URL: 'postgresql://x', JWT_SECRET: 'x'.repeat(32) };

function journal(overrides: Record<string, unknown> = {}) {
  const lease = {
    beginOperation: vi.fn(async () => ({ op: { id: 'op_1', status: 'RUNNING', output: null, errorCode: null }, replay: false,
      job: { budgetCredits: 10, spentCredits: 3 } })),
    finishOperation: vi.fn(async () => undefined),
    chargeOperation: vi.fn(async () => undefined),
    ...overrides,
  };
  const files = { put: vi.fn(), readJson: vi.fn(async () => ({ restored: true })), spill: vi.fn(async () => ({ spilled: true as const, path: 'agent-jobs/j/ops/x.json', sha256: 'a'.repeat(64), sizeBytes: 10 })) };
  const op = createOperationJournal({ lease: lease as never, files: files as never, jobId: 'job_1', token: 't', signal: new AbortController().signal });
  return { op, lease, files };
}

describe('operation journal', () => {
  it('runs new work once, records charged credits and keeps small metadata inline', async () => {
    const { op, lease } = journal();
    const value = await op('measure', { kind: 'compute', input: { a: 1 } }, async (ctx) => { expect(ctx.remainingCredits).toBe(7); ctx.charge(2); return { areaKm2: 4 }; });
    expect(value).toEqual({ areaKm2: 4 });
    expect(lease.finishOperation).toHaveBeenCalledWith('job_1', 't', 'op_1', { output: { inline: { areaKm2: 4 } }, extraCredits: 2 });
  });

  it('replays a finished operation without running it and reads spilled outputs back', async () => {
    const { op, files } = journal({ beginOperation: vi.fn(async () => ({ op: { id: 'op_1', status: 'SUCCEEDED',
      output: { spilled: true, path: 'p', sha256: 'h', sizeBytes: 1 } }, replay: true, job: {} })) });
    const work = vi.fn();
    await expect(op('summarize', { kind: 'llm' }, work)).resolves.toEqual({ restored: true });
    expect(work).not.toHaveBeenCalled();
    expect(files.readJson).toHaveBeenCalledWith('p', 'h');
  });

  it('always spills model output and records deterministic failures', async () => {
    const { op, lease, files } = journal();
    await op('summarize', { kind: 'llm' }, async () => ({ summary: 'model text' }));
    expect(files.spill).toHaveBeenCalled();
    await expect(op('bad', { kind: 'compute' }, async () => { throw createAppError({ code: 'invalid_bbox', statusCode: 400, message: 'x' }); }))
      .rejects.toMatchObject({ code: 'invalid_bbox' });
    expect(lease.finishOperation).toHaveBeenLastCalledWith('job_1', 't', 'op_1', { errorCode: 'invalid_bbox', extraCredits: 0 });
  });

  it('leaves retryable failures open for the next attempt but keeps their cost', async () => {
    const { op, lease } = journal();
    await expect(op('llm', { kind: 'llm' }, async (ctx) => { ctx.charge(1); throw createAppError({ code: 'upstream_timeout', statusCode: 504, message: 'x' }); }))
      .rejects.toBeTruthy();
    expect(lease.chargeOperation).toHaveBeenCalledWith('job_1', 't', 'op_1', 1);
    expect(lease.finishOperation).not.toHaveBeenCalled();
    expect(isRetryableJobError(createAppError({ code: 'agent_job_budget_exhausted', statusCode: 402, message: 'x' }))).toBe(false);
  });
});

describe('agent job privacy and configuration', () => {
  it('rejects geometry and model text in database-bound values', () => {
    expect(() => assertMetadataOnly({ bbox: [9, 45, 9.1, 45.1], areaKm2: 3 }, 'input')).not.toThrow();
    expect(() => assertMetadataOnly({ geometry: { type: 'Point' } }, 'input')).toThrow(expect.objectContaining({ code: 'agent_job_privacy_violation' }));
    expect(shouldSpill({ small: true }, 'compute')).toBe(false);
    expect(shouldSpill({ coordinates: [[1, 2]] }, 'compute')).toBe(true);
    expect(shouldSpill('x'.repeat(9000), 'compute')).toBe(true);
  });

  it('refuses to boot with LangSmith tracing on', () => {
    expect(() => createConfig({ ...testEnv, LANGSMITH_TRACING: 'true' })).toThrow(/LANGSMITH_TRACING/);
    expect(() => createConfig({ ...testEnv, LANGCHAIN_TRACING_V2: 'true' })).toThrow(/LANGSMITH_TRACING/);
    expect(createConfig(testEnv).AGENT_JOBS_ENABLED).toBe(false);
  });
});

describe('agent registry', () => {
  const definition = { id: 'demo_one', version: 1, tiers: ['PRO'] } as unknown as AgentDefinition;
  it('guards ids and filters by tier', () => {
    const registry = createAgentRegistry([definition, { ...definition, id: 'open_one', tiers: [] }]);
    expect(registry.list('FREE').map((item) => item.id)).toEqual(['open_one']);
    expect(registry.get('demo_one', 2)).toBeUndefined();
    expect(() => createAgentRegistry([definition, definition])).toThrow(/Duplicate/);
    expect(() => createAgentRegistry([{ ...definition, id: 'Bad-Id' }])).toThrow(/Invalid agent id/);
  });

  it('exposes only the agents listed in AGENT_JOBS_AGENTS', () => {
    const open = { ...definition, id: 'open_one', tiers: [] };
    const registry = createAgentRegistry([definition, open], ' open_one ,');
    expect(registry.list().map((item) => item.id)).toEqual(['open_one']);
    expect(registry.get('demo_one')).toBeUndefined();
    expect(createAgentRegistry([definition, open], '').list()).toHaveLength(2);
    expect(() => createAgentRegistry([definition], 'screening_vincoli')).toThrow(/Unknown agent/);
  });
});

describe('structured model output', () => {
  const schema = Type.Object({ summary: Type.String() });
  const call = { system: 's', prompt: 'p', maxTokens: 100, signal: new AbortController().signal, remainingCredits: 4 };

  it('parses JSON inside fences and prose', () => {
    expect(parseJsonObject('Sure:\n```json\n{"summary":"ok"}\n```')).toEqual({ summary: 'ok' });
    expect(parseJsonObject('no json')).toBeUndefined();
  });

  it('repairs one invalid reply and charges every call', async () => {
    const charge = vi.fn();
    const model = { invoke: vi.fn()
      .mockResolvedValueOnce({ text: '{"wrong":1}', model: 'm', credits: 1, usage: { input_tokens: 1, output_tokens: 1 } })
      .mockResolvedValueOnce({ text: '{"summary":"fixed"}', model: 'm', credits: 1, usage: { input_tokens: 1, output_tokens: 1 } }) };
    await expect(invokeStructured(model, schema, { ...call, charge })).resolves.toEqual({ value: { summary: 'fixed' }, model: 'm', repaired: true });
    expect(charge).toHaveBeenCalledTimes(2);
    expect(model.invoke.mock.calls[1]![0].maxCredits).toBe(3);
  });

  it('gives up after the repair so callers can use a template', async () => {
    const model = { invoke: vi.fn(async () => ({ text: 'nope', model: 'm', credits: 1, usage: { input_tokens: 1, output_tokens: 1 } })) };
    await expect(invokeStructured(model, schema, { ...call, charge: vi.fn() })).resolves.toBeNull();
    expect(model.invoke).toHaveBeenCalledTimes(2);
  });
});
