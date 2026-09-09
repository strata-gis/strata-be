import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Value } from 'typebox/value';
import { DiscoveryPlanResponse } from '../../src/modules/discovery/discovery.preview-schema.js';
import { DiscoveryResolveResponse, DiscoveryJobResponse } from '../../src/modules/discovery/discovery.schema.js';
import type { DiscoveryCandidate } from '../../src/modules/discovery/discovery.candidates.js';
import { evaluateKit } from './kit.js';
import { array, object, type EvaluationRuntime, type Json } from './runtime.js';

export interface Scenario { city: string; administrativeCode: string; profile: 'public_green_trees' | 'nbs_urban_climate'; cache: 'cold' | 'warm' }
const announce = (value: Json) => console.log('EVALUATION', JSON.stringify({ at: new Date().toISOString(), ...value }));
export async function evaluateScenario(runtime: EvaluationRuntime, scenario: Scenario, output: string) {
  const start = performance.now();
  const result: Json = { ...scenario, checks: {}, acquisition: null };
  const checks = object(result.checks);
  const name = `${scenario.administrativeCode}-${scenario.profile}-${scenario.cache}`;
  const save = () => writeFile(join(output, `${name}.json`), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  const pulse = setInterval(() => announce({ case: name, state: 'working', elapsedSeconds: Math.round((performance.now() - start) / 1000) }), 30_000);
  try {
    announce({ case: name, state: 'started' });
    const resolved = await runtime.call('/v1/tools/discovery-resolve', { intent: `Cerca fonti GIS per il verde urbano a ${scenario.city}`,
      comune: scenario.city, workflow: 'verde_urbano', profile: scenario.profile, agent_mode: 'auto_edit' });
    assert.equal(resolved.status, 200); assert(Value.Check(DiscoveryResolveResponse, resolved.body));
    assert.equal(resolved.body.status, 'ready');
    assert.equal(object(object(resolved.body.brief).aoi).code, scenario.administrativeCode);
    checks.verifiedAoi = true;
    result.resolve = resolved.body;
    const payload = { brief: resolved.body.brief, maxCredits: runtime.fallbackLive ? 20 : 1, agent_mode: 'auto_edit' };
    const key = randomUUID();
    const [created, duplicate] = await Promise.all([
      runtime.call('/v1/discovery/plans', payload, key), runtime.call('/v1/discovery/plans', payload, key),
    ]);
    assert.equal(created.status, 202); assert.equal(duplicate.status, 202);
    assert.equal(created.body.id, duplicate.body.id); checks.idempotentPlan = true;
    const conflict = await runtime.call('/v1/discovery/plans', { ...payload, maxCredits: payload.maxCredits === 20 ? 19 : payload.maxCredits + 1 }, key);
    assert.equal(conflict.status, 409); checks.payloadConflict = true;
    result.planId = created.body.id;
    await save();
    const searchStart = performance.now();
    await runtime.tasks.drain(runtime.app);
    const response = await runtime.call(`/v1/discovery/plans/${created.body.id}`);
    assert.equal(response.status, 200); assert(Value.Check(DiscoveryPlanResponse, response.body));
    const plan = response.body;
    result.searchMs = Math.round(performance.now() - searchStart);
    result.plan = plan;
    const diagnostics = object(plan.diagnostics);
    const candidates = array(plan.candidates).map(object);
    result.metrics = { http: diagnostics.http, probeBytesRead: diagnostics.probeBytesRead,
      cachedHarvests: array(diagnostics.harvests).map(object).filter((h) => object(h.result).cached === true).length,
      totalHarvests: array(diagnostics.harvests).length, catalogsIncomplete: diagnostics.catalogsIncomplete,
      selectable: candidates.filter((c) => array(c.modes).some((m) => m !== 'reference')).length,
      incompatibleSelectable: candidates.filter((c) => c.spatialStatus === 'incompatible' && array(c.modes).some((m) => m !== 'reference')).length,
      tabularSelectable: candidates.filter((c) => object(c.content).kind === 'table' && array(c.modes).some((m) => m !== 'reference')).length,
      stopReason: diagnostics.stopReason };
    result.operations = await runtime.repo.planSteps(String(plan.id));
    checks.terminalPlan = ['SUCCEEDED', 'PARTIAL'].includes(String(plan.status));
    checks.searchBudgetRespected = Number(object(plan.budget).creditsCharged) <= payload.maxCredits;
    checks.noFakeWeb = !array(result.operations).map(object).some(s => /example\.invalid/u.test(JSON.stringify(s.output)));
    assert(checks.terminalPlan, String(plan.error)); assert(checks.searchBudgetRespected); assert(checks.noFakeWeb);
    await save();
    announce({ case: name, state: 'preview', searchMs: result.searchMs, candidates: array(plan.candidates).length, coverage: plan.coverage });
    if (scenario.cache === 'cold') result.acquisition = await acquireSelection(runtime, plan, join(output, name));
    result.status = 'COMPLETED';
  } catch (error) {
    result.status = 'FAILED'; result.error = String(error);
    announce({ case: name, state: 'failed', error: String(error) });
  } finally {
    clearInterval(pulse);
    result.elapsedMs = Math.round(performance.now() - start);
    await save();
  }
  return result;
}

async function acquireSelection(runtime: EvaluationRuntime, plan: Json, output: string) {
  const candidates = array(plan.candidates) as Array<DiscoveryCandidate & { id: string }>;
  const eligible = candidates.filter(c => c.modes.includes('file') && c.estimatedBytes && c.estimatedBytes <= 16 * 1_048_576);
  // Explicit test authorization: at most two previewed files, 16 MiB each, 32 synthetic credits.
  const chosen = [...eligible.filter(c => !c.requirements.includes('boundary')), ...eligible.filter(c => c.requirements.includes('boundary'))]
    .filter((c, i, all) => all.findIndex(x => x.datasetId === c.datasetId) === i).slice(0, 2);
  if (!chosen.length) return { status: 'NOT_EXERCISED', reason: 'No verified downloadable candidate fits the test cap' };
  const start = performance.now();
  const payload = { planId: plan.id, planVersion: plan.version, maxCredits: 32, agent_mode: 'auto_edit',
    selection: chosen.map(c => ({ candidateId: c.id, mode: 'file', maxBytes: 16 * 1_048_576,
      allowUnverifiedContent: c.content?.status === 'unverified' })) };
  const key = randomUUID();
  const created = await runtime.call('/v1/discovery/runs', payload, key);
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const duplicate = await runtime.call('/v1/discovery/runs', payload, key);
  assert.equal(duplicate.body.id, created.body.id);
  await runtime.tasks.drain(runtime.app);
  const read = await runtime.call(`/v1/discovery/runs/${created.body.id}`);
  assert.equal(read.status, 200); assert(Value.Check(DiscoveryJobResponse, read.body));
  const run = read.body;
  const verification = run.artifact ? await evaluateKit(object(run.artifact), output) : null;
  const accounting = await runtime.repo.accounting(runtime.account.accountId);
  const ledger = accounting.ledger.filter(l => l.refId === run.id);
  assert(ledger.length <= 1); assert.equal(accounting.held, 0);
  assert(Number(object(run.budget).creditsCharged) <= 32);
  // Remove the signed capability from persisted evaluation reports.
  if (run.artifact) delete object(run.artifact).downloadUrl;
  return { elapsedMs: Math.round(performance.now() - start), selection: chosen.map(c => ({ id: c.id, title: c.title, url: c.distribution.url })),
    run, verification, checks: { idempotentRun: true, atMostOneDebit: true, noOpenHold: true, budgetRespected: true } };
}
