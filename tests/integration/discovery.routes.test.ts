import { describe, expect, it } from 'vitest';
import { createDataHubRepository } from '../../src/modules/datahub/datahub.repository.js';
import { createDiscoveryRepository } from '../../src/modules/discovery/discovery.repository.js';
import { readZipEntries } from '../../src/core/zip.js';
import { createConfig } from '../../src/core/config.js';
import { inspectDiscoveryKit } from '../../src/modules/discovery/qgis-kit.js';
import { app, prisma, token, freeToken, taskQueue, files, brief } from './discovery.fixture.js';

describe('Discovery routes', () => {
  it('publishes the Strata tool and job contracts in OpenAPI', async () => {
    const docs = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(docs.statusCode).toBe(200);
    const spec = docs.json() as { paths: Record<string, unknown> };
    expect(spec.paths['/v1/tools/discovery-resolve']).toBeTruthy();
    expect(spec.paths['/v1/discovery/runs']).toBeTruthy();
    expect(spec.paths['/v1/discovery/runs/{id}']).toBeTruthy();
  });

  it('resolves natural language or asks the existing agent to clarify', async () => {
    const ready = await app.inject({
      method: 'POST',
      url: '/v1/tools/discovery-resolve',
      headers: { authorization: `Bearer ${token}` },
      payload: { intent: 'inquadramento urbanistico di Bologna' },
    });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({
      tool: 'discovery_resolve',
      status: 'ready',
      brief: { comune: 'Bologna', territory: 'Emilia-Romagna', workflow: 'inquadramento' },
    });

    const clarify = await app.inject({
      method: 'POST',
      url: '/v1/tools/discovery-resolve',
      headers: { authorization: `Bearer ${token}` },
      payload: { intent: 'cerca fonti' },
    });
    expect(clarify.statusCode).toBe(200);
    expect(clarify.json().status).toBe('needs_clarification');
    expect(clarify.json().questions.length).toBeGreaterThan(0);
  });

  it('rejects brief-only runs without credits or dispatch', async () => {
    const before = await prisma.creditHold.count();
    const pending = taskQueue.pendingCount();
    const result = await app.inject({ method: 'POST', url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}` }, payload: { brief, agent_mode: 'auto_edit' } });
    expect(result.statusCode).toBe(409);
    expect(result.json().error).toBe('discovery_plan_required');
    expect(await prisma.creditHold.count()).toBe(before);
    expect(taskQueue.pendingCount()).toBe(pending);
  });

  it('creates one preview under concurrent duplicate requests, with explicit gaps and no download', async () => {
    const request = { method: 'POST' as const, url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'preview-race' },
      payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } };
    const results = await Promise.all([app.inject(request), app.inject(request)]);
    expect(results.map((r) => r.statusCode)).toEqual([202, 202]);
    const id = results[0]!.json().id;
    expect(results[1]!.json().id).toBe(id);
    expect(await prisma.discoveryPlan.count()).toBe(1);
    expect(await prisma.discoveryDispatch.count()).toBe(1);
    const changed = await app.inject({ ...request, payload: { ...request.payload, maxCredits: 2 } });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('idempotency_conflict');
    await taskQueue.drain(app);
    const response = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${id}`, headers: { authorization: `Bearer ${token}` } });
    expect(response.json()).toMatchObject({ status: 'SUCCEEDED', coverage: { complete: false, missing: ['basemap'] },
      budget: { maxCredits: 1, creditsCharged: 1 } });
    expect(response.json().candidates).toHaveLength(1);
    expect(response.json().candidates[0]).toMatchObject({ modes: ['file', 'service'], requirements: ['boundary'] });
    expect(await prisma.dataJob.count()).toBe(0);
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } })).status).toBe('SETTLED');
    const outsider = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${id}`, headers: { authorization: `Bearer ${freeToken}` } });
    expect(outsider.statusCode).toBe(404);
  });

  it('delivers the approved subset once under duplicate task delivery and preserves partial project coverage', async () => {
    const plan = await prisma.discoveryPlan.findFirstOrThrow({ include: { candidates: true } });
    const request = { method: 'POST' as const, url: '/v1/discovery/runs', headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'selected-run' },
      payload: { planId: plan.id, planVersion: plan.version, selection: [{ candidateId: plan.candidates[0]!.id, mode: 'file' }], maxCredits: 2, agent_mode: 'auto_edit' } };
    const created = await app.inject(request);
    expect(created.statusCode, created.body).toBe(202);
    const id = created.json().id;
    expect((await app.inject(request)).json().id).toBe(id);
    const step = await prisma.discoveryStep.findFirstOrThrow({ where: { runId: id, key: 'execute' } });
    const task = { method: 'POST' as const, url: '/internal/tasks/discovery-step',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET }, payload: { stepId: step.id } };
    const deliveries = await Promise.all([app.inject(task), app.inject(task)]);
    expect(deliveries.map((r) => r.statusCode)).toEqual([200, 200]);
    await taskQueue.drain(app);
    const response = await app.inject({ method: 'GET', url: `/v1/discovery/runs/${id}`, headers: { authorization: `Bearer ${token}` } });
    expect(response.json()).toMatchObject({ status: 'SUCCEEDED', phase: 'complete', coverage: { complete: false, missing: ['basemap'] },
      artifact: { format: 'ZIP' }, budget: { maxCredits: 2, creditsCharged: 1 } });
    const run = await prisma.discoveryRun.findUniqueOrThrow({ where: { id } });
    expect(await prisma.creditLedger.count({ where: { refId: id, type: 'DEBIT' } })).toBe(1);
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: run.creditHoldId! } })).status).toBe('SETTLED');
    const entries = readZipEntries(files.get(run.storagePath!)!);
    const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json')!.data.toString());
    expect(manifest).toMatchObject({ schemaVersion: 'strata-discovery/1', layerCount: 1, rasterClipPerformed: false, reprojectionPerformed: false,
      layers: [{ mode: 'file', nativeCrs: 'EPSG:4326', featureCount: 1 }] });
    expect(await prisma.discoveryObject.count({ where: { runId: id, kind: 'temporary', deletedAt: null } })).toBe(0);
    await expect(prisma.discoveryRun.update({ where: { id }, data: { selection: [] } })).rejects.toThrow(/immutable/u);
  });

  it('resumes a persisted extraction after a crash and fences stale writers without a second debit', async () => {
    const previous = await prisma.discoveryRun.findFirstOrThrow({ where: { status: 'SUCCEEDED' } });
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id: previous.planId! } });
    const meta = previous.metadata as any;
    const result = structuredClone(meta.results[0]);
    const created = await app.inject({ method: 'POST', url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'resume-acquisition' },
      payload: { planId: plan.id, planVersion: plan.version, selection: [{ candidateId: result.candidateId, mode: 'file' }], maxCredits: 2, agent_mode: 'auto_edit' } });
    expect(created.statusCode, created.body).toBe(202);
    const id = created.json().id;
    const entries = readZipEntries(files.get(previous.storagePath!)!);
    for (const file of result.files) {
      const oldPath = file.storagePath;
      file.storagePath = oldPath.replace(previous.id, id);
      files.set(file.storagePath, entries.find((e) => e.name === file.name)!.data);
    }
    const repo = createDiscoveryRepository(prisma);
    const step = await prisma.discoveryStep.findFirstOrThrow({ where: { runId: id, key: 'execute' } });
    const lease = (await repo.claimStep(step.id))!;
    const operation = await repo.beginRunOperation(id, step.id, lease, `acquire:${result.key}`, 'acquisition', {});
    await Promise.all([repo.finishAcquisition(operation.id, result, 1, { id: step.id, token: lease }), repo.finishAcquisition(operation.id, result, 1, { id: step.id, token: lease })]);
    expect((await prisma.discoveryRun.findUniqueOrThrow({ where: { id } })).spentCredits).toBe(1);
    await prisma.discoveryStep.update({ where: { id: step.id }, data: { leaseUntil: new Date(0) } });
    await expect(repo.finishAcquisition(operation.id, result, 1, { id: step.id, token: lease })).rejects.toThrow('lease lost');
    await repo.redispatchExpiredStep(step.id);
    await prisma.discoveryStep.update({ where: { id: step.id }, data: { nextAttemptAt: new Date(0) } });
    await taskQueue.drain(app);
    const resumed = await prisma.discoveryRun.findUniqueOrThrow({ where: { id } });
    expect(resumed).toMatchObject({ status: 'SUCCEEDED', spentCredits: 1 });
    expect(await prisma.creditLedger.count({ where: { refId: id, type: 'DEBIT' } })).toBe(1);
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: resumed.creditHoldId! } })).status).toBe('SETTLED');
    expect((await prisma.discoveryStep.findUniqueOrThrow({ where: { id: step.id } })).attempts).toBe(2);
  });

  it('records one scoped ExpertDecision and preserves historical run selection on correction', async () => {
    const run = await prisma.discoveryRun.findFirstOrThrow({ where: { status: 'SUCCEEDED' } });
    const url = `/v1/discovery/runs/${run.id}/reviews`;
    const payload = { planVersion: run.planVersion, reason: 'Synthetic QGIS provider validation',
      outcome: { status: 'PARTIAL', importedLayers: 1, rejectedLayers: 1, reprojectionPerformed: false, rasterClipPerformed: false } };
    const request = { method: 'POST' as const, url, payload, headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'desktop-review-once' } };
    const reviews = await Promise.all([app.inject(request), app.inject(request)]);
    expect(reviews.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(reviews[0]!.json().id).toBe(reviews[1]!.json().id);
    expect(reviews[0]!.json().decision).toMatchObject({ schemaVersion: 'strata-expert-decision/1', groundTruth: false,
      downstreamOutcome: { status: 'PARTIAL' }, scope: { domain: 'gis-source-discovery' } });
    expect((await app.inject({ ...request, payload: { ...payload, reason: 'different' } })).statusCode).toBe(409);
    expect((await app.inject({ ...request, headers: { authorization: `Bearer ${freeToken}`, 'idempotency-key': 'foreign-review' } })).statusCode).toBe(404);
    const view = await app.inject({ method: 'GET', url: `/v1/discovery/runs/${run.id}`, headers: { authorization: `Bearer ${token}` } });
    expect(view.json()).toMatchObject({ status: 'SUCCEEDED', desktopValidation: { status: 'PARTIAL', verifiedByServer: false },
      decisionCase: { hitl: { automaticL3: false }, outcome: { desktop: { status: 'PARTIAL' } } } });
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id: run.planId! }, include: { candidates: true } });
    const corrected = await app.inject({ method: 'POST', url: `/v1/discovery/plans/${plan.id}/reviews`,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'classify-correction' }, payload: { planVersion: plan.version,
        reason: 'Synthetic expert narrows the thematic classification', evidence: [{ sourceRef: 'synthetic:fixture', description: 'Test evidence' }],
        selection: [{ candidateId: plan.candidates[0]!.id, mode: 'service' }], corrections: [{ candidateId: plan.candidates[0]!.id, requirements: [] }] } });
    expect(corrected.statusCode, corrected.body).toBe(201);
    expect(corrected.json().planVersion).toBe(plan.version + 1);
    expect(corrected.json().decision.humanDecision.selection).toEqual([{ candidateId: plan.candidates[0]!.id, mode: 'service' }]);
    expect((await prisma.discoveryRun.findUniqueOrThrow({ where: { id: run.id } })).selection).toEqual(run.selection);
    expect((await prisma.discoveryPlan.findUniqueOrThrow({ where: { id: plan.id } })).coverage).toMatchObject({ complete: false, missing: ['boundary', 'basemap'] });
    const updated = await app.inject({ method: 'GET', url: `/v1/discovery/plans/${plan.id}`, headers: { authorization: `Bearer ${token}` } });
    expect(updated.json().candidates.find((c: { id: string }) => c.id === plan.candidates[0]!.id).eligibleRequirementsByMode)
      .toEqual({ file: [], service: [] });
  });

  it('keeps identical dataset identifiers distinct across catalog endpoints', async () => {
    const endpoint = await prisma.dataSourceEndpoint.findFirstOrThrow();
    const second = await prisma.dataSourceEndpoint.create({ data: { ...endpoint, id: undefined, url: endpoint.url + '/synthetic-second' } });
    const repo = createDataHubRepository(prisma);
    const a = await repo.upsertCatalogRecord({ dataSourceId: endpoint.dataSourceId, dataSourceEndpointId: endpoint.id, externalId: 'test:duplicate', title: 'First' });
    const b = await repo.upsertCatalogRecord({ dataSourceId: endpoint.dataSourceId, dataSourceEndpointId: second.id, externalId: 'test:duplicate', title: 'Second' });
    expect(a.id).not.toBe(b.id);
    expect((await repo.upsertCatalogRecord({ dataSourceId: endpoint.dataSourceId, dataSourceEndpointId: endpoint.id, externalId: 'test:duplicate', title: 'Refreshed' })).id).toBe(a.id);
    await prisma.catalogRecord.deleteMany({ where: { externalId: 'test:duplicate' } });
    await prisma.dataSourceEndpoint.delete({ where: { id: second.id } });
  });

  it('fences expired catalog workers and applies spatial filtering before the record limit', async () => {
    const endpoint = await prisma.dataSourceEndpoint.findFirstOrThrow();
    const repo = createDataHubRepository(prisma);
    await prisma.catalogHarvest.deleteMany({ where: { endpointId: endpoint.id } });
    expect((await repo.claimHarvest(endpoint.id, 'old')).count).toBe(1);
    expect((await repo.claimHarvest(endpoint.id, 'duplicate')).count).toBe(0);
    await prisma.catalogHarvest.update({ where: { endpointId: endpoint.id }, data: { leaseUntil: new Date(0) } });
    expect((await repo.claimHarvest(endpoint.id, 'new')).count).toBe(1);
    expect((await repo.finishHarvest(endpoint.id, { token: 'old', status: 'FAILED', pageCount: 0, recordCount: 0 })).count).toBe(0);
    expect((await repo.checkpointHarvest(endpoint.id, 'new', { nextUrl: 'https://example.test/next', pageCount: 20, recordCount: 500 })).count).toBe(1);
    expect((await repo.finishHarvest(endpoint.id, { token: 'new', status: 'PARTIAL', pageCount: 20, recordCount: 500 })).count).toBe(1);
    await prisma.catalogRecord.createMany({ data: Array.from({ length: 501 }, (_, i) => ({ dataSourceId: endpoint.dataSourceId,
      dataSourceEndpointId: endpoint.id, externalId: `spatial:${i}`, title: 'Synthetic boundary', bbox: [50, 50, 51, 51] })) });
    const inside = await repo.upsertCatalogRecord({ dataSourceId: endpoint.dataSourceId, dataSourceEndpointId: endpoint.id,
      externalId: 'spatial:inside', title: 'Synthetic boundary', bbox: [0, 0, 5, 5] });
    const matches = await repo.findSourceMatches('', 10, { discovery: true, bbox: [1, 1, 2, 2] });
    expect(matches.flatMap((s) => s.catalogRecords).some((r) => r.id === inside.id)).toBe(true);
    expect(matches.flatMap((s) => s.catalogRecords).filter((r) => r.externalId.startsWith('spatial:'))).toHaveLength(1);
    await prisma.catalogRecord.deleteMany({ where: { externalId: { startsWith: 'spatial:' } } });
    await prisma.catalogHarvest.deleteMany({ where: { endpointId: endpoint.id } });
  });

  it('cancels a queued search idempotently and settles its hold before returning CANCELLED', async () => {
    const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'cancel-preview' }, payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
    expect(created.statusCode, created.body).toBe(202);
    const id = created.json().id;
    const cancel = { method: 'POST' as const, url: `/v1/discovery/plans/${id}/cancel`, headers: { authorization: `Bearer ${token}` } };
    const responses = await Promise.all([app.inject(cancel), app.inject(cancel)]);
    for (const response of responses) expect(response.json()).toMatchObject({ id, status: 'CANCELLED', cancelRequested: true });
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    const hold = await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } });
    expect(hold.status).toBe('SETTLED');
    expect(hold.settledTokens).toBe(0);
    await taskQueue.drain(app);
    expect(await prisma.discoveryCandidate.count({ where: { planId: id } })).toBe(0);
  });

  it('recovers an expired worker lease without repeating its reservation or charge', async () => {
    const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'recover-preview' }, payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
    const id = created.json().id;
    const repo = createDiscoveryRepository(prisma);
    const step = await prisma.discoveryStep.findFirstOrThrow({ where: { planId: id, key: 'search' } });
    const lease = (await repo.claimStep(step.id))!;
    await repo.beginPlanOperation(id, step.id, lease, 'registry', 'registry', {}, 1);
    await prisma.discoveryStep.update({ where: { id: step.id }, data: { leaseUntil: new Date(Date.now() - 1) } });
    const reconcile = { method: 'POST' as const, url: '/internal/tasks/discovery-reconcile',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET }, payload: {} };
    expect((await app.inject(reconcile)).statusCode).toBe(200);
    expect((await prisma.discoveryDispatch.findUniqueOrThrow({ where: { stepId: step.id } })).generation).toBe(1);
    await prisma.discoveryDispatch.update({ where: { stepId: step.id }, data: { nextAttemptAt: new Date(0) } });
    await app.inject(reconcile);
    await taskQueue.drain(app);
    const plan = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id } });
    expect(plan).toMatchObject({ status: 'SUCCEEDED', spentCredits: 1 });
    expect((await prisma.discoveryStep.findUniqueOrThrow({ where: { id: step.id } })).attempts).toBe(2);
    expect(await prisma.creditLedger.count({ where: { refId: id, type: 'DEBIT' } })).toBe(1);
    expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: plan.creditHoldId! } })).status).toBe('SETTLED');
  });

  it('searches the registry with territory without changing CatalogSearchItem shape', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/tools/catalog-search',
      headers: { authorization: `Bearer ${token}` },
      payload: { query: 'Geoportale', territory: 'Emilia-Romagna', bbox: [11.2, 44.4, 11.5, 44.6], limit: 5 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ tool: 'catalog_search' });
    expect(response.json().items[0]).toMatchObject({
      title: 'Geoportale Emilia-Romagna test',
      trustLevel: 'official',
      registryFirst: true,
    });
    expect(response.json().items[0]).toHaveProperty('endpointId');
    expect(response.json().items[0]).toHaveProperty('reason');
  });

  it('rejects an incomplete brief and FREE discovery_run', async () => {
    const incomplete = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        brief: { targetCrs: 'EPSG:25832', workflow: 'inquadramento', layerTypes: [], trustedOnly: true },
        agent_mode: 'auto_edit',
      },
    });
    expect(incomplete.statusCode).toBe(409);
    expect(incomplete.json().error).toBe('discovery_plan_required');

    const denied = await app.inject({
      method: 'POST',
      url: '/v1/discovery/runs',
      headers: { authorization: `Bearer ${freeToken}`, 'idempotency-key': 'free-run' },
      payload: { planId: 'missing-plan', maxCredits: 1, agent_mode: 'auto_edit' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('tool_not_allowed');
  });
});
