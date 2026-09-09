import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evaluationRuntime, array, object, type Json } from './discovery-eval/runtime.js';
import { evaluateScenario } from './discovery-eval/scenario.js';
import { evaluateKit } from './discovery-eval/kit.js';
import { publicMetadata } from '../src/core/public-http.js';

const output = process.argv[2];
if (!output) throw new Error('Usage: node --import tsx scripts/discovery-eval-supplement.ts /absolute/ssd/output');
const runtime = await evaluationRuntime(output);
const report: Json = { kind: 'targeted-live-backend-integration', staging: false, syntheticAccount: true,
  startedAt: new Date().toISOString(), guards: [], acquisitions: [] };
const save = () => writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
const pulse = setInterval(() => console.log('EVALUATION', JSON.stringify({ state: 'supplement-working', at: new Date().toISOString() })), 30_000);
try {
  // Pure natural language and ambiguity are tested separately from the city-hinted baseline.
  for (const [intent, expected] of [
    ['Cerca il censimento degli alberi e il verde pubblico a Roma', 'ready'],
    ['Cerca fonti per il verde pubblico a Samone', 'needs_clarification'],
    ['Cerca fonti per il verde pubblico', 'needs_clarification'],
  ]) {
    const response = await runtime.call('/v1/tools/discovery-resolve', { intent, profile: 'public_green_trees', agent_mode: 'auto_edit' });
    array(report.guards).push({ intent, expected, passed: response.status === 200 && response.body.status === expected, response });
  }
  const scenario = await evaluateScenario(runtime, { city: 'Roma', administrativeCode: '058091', profile: 'nbs_urban_climate', cache: 'warm' }, output);
  assert.equal(scenario.status, 'COMPLETED');
  const plan = object(scenario.plan);
  report.planId = plan.id;
  const candidate = array(plan.candidates).map(object).find(c => object(c.distribution).typeName === 'geonode:cus_2016');
  assert(candidate, 'The independently identified Lazio WFS must occur in the preview');
  report.candidate = candidate;
  const countUrl = new URL(String(object(candidate.distribution).url));
  for (const [key, value] of Object.entries({ service: 'WFS', request: 'GetFeature', version: '2.0.0',
    typeNames: String(object(candidate.distribution).typeName), outputFormat: 'application/json',
    srsName: 'urn:ogc:def:crs:OGC:1.3:CRS84', count: '1', startIndex: '0',
    bbox: `${array(object(plan.brief).bbox).join(',')},urn:ogc:def:crs:OGC:1.3:CRS84` })) countUrl.searchParams.set(key, value);
  const countResponse = await publicMetadata(countUrl.href);
  assert.equal(countResponse.status, 200);
  const reference = object(JSON.parse(countResponse.text));
  const numberMatched = Number(reference.numberMatched);
  assert(Number.isSafeInteger(numberMatched) && numberMatched > 0);
  report.wfsReference = { verifiedAt: new Date().toISOString(), numberMatched, numberReturned: reference.numberReturned, crs: reference.crs };
  const beforeLegacy = await runtime.repo.accounting(runtime.account.accountId);
  const legacy = await runtime.call('/v1/discovery/runs', { brief: plan.brief, agent_mode: 'auto_edit' }, randomUUID());
  const afterLegacy = await runtime.repo.accounting(runtime.account.accountId);
  array(report.guards).push({ name: 'legacy-brief', passed: legacy.status === 409 && legacy.body.error === 'discovery_plan_required'
    && beforeLegacy.available === afterLegacy.available && beforeLegacy.held === afterLegacy.held, response: legacy });
  const payload = { planId: plan.id, planVersion: plan.version, maxCredits: 16, agent_mode: 'auto_edit',
    selection: [{ candidateId: candidate.id, mode: 'file', maxBytes: 16 * 1_048_576 }] };
  const stale = await runtime.call('/v1/discovery/runs', { ...payload, planVersion: Number(plan.version) + 1 }, randomUUID());
  array(report.guards).push({ name: 'stale-plan-version', passed: stale.status === 409, response: stale });
  for (const mode of ['service', 'file']) {
    const request: Json = { ...payload, maxCredits: mode === 'service' ? 0 : 16,
      selection: [{ candidateId: candidate.id, mode, ...(mode === 'file' ? { maxBytes: 16 * 1_048_576 } : {}) }] };
    const key = randomUUID();
    const start = performance.now();
    const [created, duplicate] = await Promise.all([
      runtime.call('/v1/discovery/runs', request, key), runtime.call('/v1/discovery/runs', request, key),
    ]);
    assert.equal(created.status, 202); assert.equal(duplicate.body.id, created.body.id);
    await runtime.tasks.drain(runtime.app);
    const read = await runtime.call(`/v1/discovery/runs/${created.body.id}`);
    assert.equal(read.status, 200);
    const run = read.body;
    const verification = run.artifact ? await evaluateKit(object(run.artifact), join(output, mode)) : null;
    if (run.artifact) delete object(run.artifact).downloadUrl;
    const accounting = await runtime.repo.accounting(runtime.account.accountId);
    assert.equal(accounting.held, 0);
    const ledger = accounting.ledger.filter(l => l.refId === run.id);
    assert(ledger.length <= 1);
    assert.equal(Math.abs(ledger.reduce((total, entry) => total + entry.amount, 0)), Number(object(run.budget).creditsCharged));
    assert(Number(object(run.budget).creditsCharged) <= Number(request.maxCredits));
    array(report.acquisitions).push({ mode, elapsedMs: Math.round(performance.now() - start), run, verification });
    if (mode === 'file') {
      const result = object(array(run.results)[0]);
      const wfs = object(result.wfs);
      array(report.guards).push({ name: 'lazio-wfs-complete', passed: run.status === 'SUCCEEDED'
        && wfs.featureCount === numberMatched && wfs.numberMatched === numberMatched
        && array(verification?.layers).some((l) => object(l).featureCount === numberMatched && object(l).opened === true),
        expected: numberMatched, reported: wfs.featureCount, pages: wfs.pages, status: run.status });
    }
    await save();
  }
  // Cancellation and review use the real persisted preview without pretending a QGIS import occurred.
  const queued = await runtime.call('/v1/discovery/runs', payload, randomUUID());
  assert.equal(queued.status, 202);
  const cancels = await Promise.all([0, 1].map(() => runtime.call(`/v1/discovery/runs/${queued.body.id}/cancel`, {})));
  await runtime.tasks.drain(runtime.app);
  const cancelled = await runtime.call(`/v1/discovery/runs/${queued.body.id}`);
  array(report.guards).push({ name: 'cancel-run-duplicate', passed: cancels.every(c => c.status === 200)
    && cancelled.body.status === 'CANCELLED', responses: cancels, status: cancelled.body.status });
  const key = randomUUID();
  const review = { planVersion: plan.version, reason: 'Backend integration selects the verified Lazio land-cover distribution; desktop import remains untested.',
    evidence: [{ sourceRef: object(candidate.distribution).url, description: String(candidate.title) }],
    selection: [{ candidateId: candidate.id, mode: 'service' }], agent_mode: 'auto_edit' };
  const reviews = await Promise.all([0, 1].map(() => runtime.call(`/v1/discovery/plans/${plan.id}/reviews`, review, key)));
  array(report.guards).push({ name: 'review-duplicate', passed: reviews.every(r => r.status === 201)
    && reviews[0]!.body.id === reviews[1]!.body.id, response: reviews[0] });
  report.accounting = await runtime.repo.accounting(runtime.account.accountId);
  assert.equal(object(report.accounting).held, 0);
  report.status = array(report.guards).every(g => object(g).passed === true) ? 'COMPLETED' : 'FAILED';
  if (report.status === 'FAILED') process.exitCode = 1;
} catch (error) { report.status = 'FAILED'; report.error = String(error); process.exitCode = 1; }
finally { clearInterval(pulse); report.finishedAt = new Date().toISOString(); await save(); await runtime.close(); }
console.log('EVALUATION', JSON.stringify({ status: report.status, output }));
