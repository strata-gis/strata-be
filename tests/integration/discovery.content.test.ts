import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createDiscoveryRepository } from '../../src/modules/discovery/discovery.repository.js';
import { object } from '../../src/modules/datahub/connectors/catalog.types.js';
import { app, prisma, token, taskQueue, brief } from './discovery.fixture.js';
const headers = () => ({ authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() });
it('documents preview verification, diagnostics and acquisition consent in the desktop OpenAPI contract', async () => {
  const response = await app.inject({ url: '/docs/json' });
  expect(response.statusCode).toBe(200);
  const paths = object(response.json().paths);
  const preview = object(object(object(object(paths['/v1/discovery/plans/{id}']).get).responses)['200']);
  const schema = object(object(object(preview.content)['application/json']).schema);
  const properties = object(schema.properties);
  const candidate = object(object(object(properties.candidates).items).properties);
  expect(object(object(candidate.content).properties)).toHaveProperty('hasUnlinkedTables');
  expect(object(object(candidate.eligibleRequirementsByMode).properties)).toHaveProperty('file');
  expect(candidate).toHaveProperty('spatialEvidence');
  expect(candidate).toHaveProperty('observationPeriod');
  expect(object(object(properties.diagnostics).properties)).toMatchObject({
    registryVerificationLimit: { type: 'integer' }, exclusions: { type: 'array' }, harvests: { type: 'array' } });
  const runRequest = JSON.stringify(object(paths['/v1/discovery/runs']).post);
  expect(runRequest).toContain('allowUnverifiedContent');
  expect(runRequest).toContain('maxBytes');
});
async function plan() {
  const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers: headers(),
    payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
  expect(created.statusCode).toBe(202); await taskQueue.drain(app);
  return prisma.discoveryPlan.findUniqueOrThrow({ where: { id: created.json().id }, include: { candidates: true } });
}
it('requires byte limit and explicit consent for unknown content and pins that authorization', async () => {
  const p = await plan(); const row = p.candidates[0]!;
  const data = { ...object(row.data), modes: ['file'], distribution: { protocol: 'HTTP', url: 'https://example.invalid/data.zip', id: 'zip' },
    content: { kind: 'unknown', status: 'unverified', reason: 'Range unsupported', bytesRead: 0 } };
  await prisma.discoveryCandidate.update({ where: { id: row.id }, data: { data } });
  const body = { planId: p.id, planVersion: p.version, maxCredits: 16, agent_mode: 'auto_edit',
    selection: [{ candidateId: row.id, mode: 'file', maxBytes: 16_777_216, allowUnverifiedContent: false }] };
  const denied = await app.inject({ method: 'POST', url: '/v1/discovery/runs', headers: headers(), payload: body });
  expect(denied.statusCode).toBe(409); expect(denied.json().error).toBe('discovery_content_consent_required');
  expect(await prisma.discoveryRun.count({ where: { planId: p.id } })).toBe(0);
  body.selection[0]!.allowUnverifiedContent = true;
  const request = { method: 'POST' as const, url: '/v1/discovery/runs', headers: headers(), payload: body };
  const [first, duplicate] = await Promise.all([app.inject(request), app.inject(request)]);
  expect(first.statusCode, first.body).toBe(202); expect(duplicate.json().id).toBe(first.json().id);
  const run = await prisma.discoveryRun.findUniqueOrThrow({ where: { id: first.json().id } });
  expect(run.selection).toMatchObject([{ allowUnverifiedContent: true, maxBytes: 16_777_216 }]);
  expect(object(run.metadata).coverage).toMatchObject({ complete: false });
  await app.inject({ method: 'POST', url: `/v1/discovery/runs/${run.id}/cancel`, headers: headers(), payload: {} });
  await taskQueue.drain(app);
  expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: run.creditHoldId! } })).status).toBe('SETTLED');
});
it('rejects obsolete plan verification without creating a hold or run', async () => {
  const p = await plan();
  await prisma.discoveryPlan.update({ where: { id: p.id }, data: { profile: { ...object(p.profile), verificationPolicy: 'old' } } });
  const consulted = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${p.id}`, headers: headers() });
  expect(consulted.statusCode).toBe(200);
  expect(consulted.json().decisionCase.provenance.ruleVersion).toBe('old');
  const result = await app.inject({ method: 'POST', url: '/v1/discovery/runs', headers: headers(), payload: {
    planId: p.id, planVersion: p.version, maxCredits: 0, selection: [{ candidateId: p.candidates[0]!.id, mode: 'service' }], agent_mode: 'auto_edit' } });
  expect(result.statusCode).toBe(409); expect(result.json().error).toBe('discovery_plan_stale');
  expect(await prisma.discoveryRun.count({ where: { planId: p.id } })).toBe(0);
});
it('serializes probe reservations and retains caps after lease recovery', async () => {
  const result = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers: headers(), payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
  const planId = result.json().id;
  const repo = createDiscoveryRepository(prisma);
  const step = await prisma.discoveryStep.findFirstOrThrow({ where: { planId, key: 'search' } });
  const lease = (await repo.claimStep(step.id))!;
  const worker = { id: step.id, token: lease };
  const reservations = await Promise.all(Array.from({ length: 3 }, () => repo.reserveProbeBytes(planId, 'file', 524_288, worker)));
  expect(reservations.filter(Boolean)).toHaveLength(2);
  await prisma.discoveryStep.update({ where: { id: step.id }, data: { leaseUntil: new Date(0) } });
  const recovered = { id: step.id, token: (await repo.claimStep(step.id))! };
  expect(await repo.reserveProbeBytes(planId, 'file', 1, recovered)).toBe(false);
  await expect(repo.reserveProbeBytes(planId, 'other', 1, worker)).rejects.toMatchObject({ code: 'discovery_lease_lost' });
  await repo.finishPlan(planId, { complete: false }, undefined, recovered);
  await repo.finishStep(step.id, recovered.token, {});
});
