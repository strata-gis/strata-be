import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { app, prisma, token, taskQueue, brief } from './discovery.fixture.js';
import { seedEfficacyCatalog } from './discovery.efficacy.fixture.js';
import { object } from '../../src/modules/datahub/connectors/catalog.types.js';
beforeEach(async () => seedEfficacyCatalog(prisma));
async function preview() {
  const headers = { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() };
  const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers,
    payload: { brief: { ...brief, workflow: 'verde_urbano', profile: 'public_green_trees', layerTypes: [], territory: 'Synthetic' }, maxCredits: 1, agent_mode: 'auto_edit' } });
  expect(created.statusCode, created.body).toBe(202); await taskQueue.drain(app);
  return (await app.inject({ url: `/v1/discovery/plans/${created.json().id}`, headers })).json();
}
it('retrieves a known dataset beyond the former 500-record cut', async () => {
  const parent = await prisma.catalogRecord.findFirstOrThrow({ where: { externalId: 'fixture-01' } });
  await prisma.catalogRecord.createMany({ data: Array.from({ length: 600 }, (_, i) => ({ id: `aaa-synthetic-${i.toString().padStart(4, '0')}`,
    dataSourceId: parent.dataSourceId, dataSourceEndpointId: parent.dataSourceEndpointId,
    externalId: `bulk-decoy-${i}`, title: 'Administrative boundary reference', keywords: [], bbox: [0, 0, 3, 3],
    metadata: { distributions: [{ id: String(i), protocol: 'REFERENCE', url: `https://example.invalid/${i}` }] } })) });
  const plan = await preview();
  expect(plan.coverage.complete).toBe(true);
  expect(plan.diagnostics.catalogRecords).toBeGreaterThan(500);
  expect(plan.candidates.some((c: { title: string }) => c.title === 'Tree inventory')).toBe(true);
});
it('refills the preview after the first 48 verifications fail', async () => {
  const parent = await prisma.catalogRecord.findFirstOrThrow({ where: { externalId: 'fixture-03' } });
  await prisma.catalogRecord.deleteMany({ where: { id: { not: parent.id } } });
  const distribution = (object(parent.metadata).distributions as Array<Record<string, unknown>>)[0]!;
  await prisma.catalogRecord.createMany({ data: Array.from({ length: 70 }, (_, i) => ({ dataSourceId: parent.dataSourceId,
    dataSourceEndpointId: parent.dataSourceEndpointId, externalId: `bad-${i}`, title: `Tree inventory unavailable ${i}`,
    keywords: [], bbox: [0, 0, 3, 3], metadata: { license: 'Unknown', distributions: [{ ...distribution, id: `bad-${i}`, typeName: `bad-${i}`, estimatedBytes: 1 }] } })) });
  const plan = await preview();
  expect(plan.diagnostics.verified).toBeGreaterThan(48);
  expect(plan.candidates.find((c: { title: string }) => c.title === 'Tree inventory').modes).toContain('file');
  expect(plan.coverage.covered).toContain('trees');
  expect(plan.candidates.length).toBeLessThanOrEqual(48);
});
