import { beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
const provider = vi.hoisted(() => ({ search: vi.fn(), fetchPage: vi.fn() }));
vi.mock('../../src/modules/search/search.provider.js', () => ({ createWebSearchProvider: () => ({ search: provider.search }) }));
vi.mock('../../src/modules/fetch/fetch.provider.js', () => ({ createWebFetchProvider: () => ({ fetchPage: provider.fetchPage }) }));
vi.mock('../../src/modules/discovery/discovery.web-candidates.js', async () => {
  const { registryCandidates } = await import('../../src/modules/discovery/discovery.candidates.js');
  return { candidatesFromWeb: (...args: unknown[]) => {
    if (!(args[0] as { url: string }).url.endsWith('/second')) return [];
    return registryCandidates([{ id: 'alternative', name: 'Synthetic publisher', trustLevel: 'OFFICIAL', license: 'CC-BY-4.0', attribution: 'Synthetic',
      endpoints: [{ id: 'alternative', url: 'local-test://alternative', protocol: 'WFS' }],
      catalogRecords: [{ id: 'trees', externalId: 'trees', title: 'Tree inventory', keywords: [], bbox: [0, 0, 3, 3], harvestedAt: new Date(),
        metadata: { distributions: [{ id: 'trees', protocol: 'WFS', typeName: 'trees', url: 'local-test://alternative' }] } }],
    }], args[3] as Parameters<typeof registryCandidates>[1], args[4] as Parameters<typeof registryCandidates>[2], 1);
  } };
});
import { app, prisma, token, taskQueue, brief } from './discovery.fixture.js';
import { seedEfficacyCatalog } from './discovery.efficacy.fixture.js';
beforeEach(async () => {
  vi.clearAllMocks(); await seedEfficacyCatalog(prisma);
  await prisma.catalogRecord.deleteMany({ where: { externalId: 'fixture-03' } });
  for (const [toolName, credits] of [['web_search', 2], ['web_fetch', 3]] as const) await prisma.toolPrice.upsert({
    where: { toolName }, create: { toolName, credits }, update: { credits } });
  provider.search.mockResolvedValue({ items: ['first', 'second', 'third'].map((id) => ({ url: `https://catalog.example.test/${id}`, title: 'Trees', snippet: '' })) });
  provider.fetchPage.mockResolvedValue({ title: 'Synthetic page', content: 'Synthetic content' });
});
async function search(maxCredits: number) {
  const headers = { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() };
  const payload = { brief: { ...brief, workflow: 'verde_urbano', profile: 'public_green_trees', layerTypes: [], territory: 'Synthetic' }, maxCredits, agent_mode: 'auto_edit' };
  const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers, payload });
  expect(created.statusCode, created.body).toBe(202); await taskQueue.drain(app);
  const plan = (await app.inject({ url: `/v1/discovery/plans/${created.json().id}`, headers })).json();
  const duplicate = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers, payload });
  expect(duplicate.json().id).toBe(plan.id); await taskQueue.drain(app);
  return plan;
}
it('reads a second result for the remaining gap and charges each persisted operation once', async () => {
  const plan = await search(9);
  expect(plan.coverage.complete).toBe(true);
  expect(provider.search).toHaveBeenCalledTimes(1);
  expect(provider.fetchPage).toHaveBeenCalledTimes(2);
  expect(provider.search.mock.calls[0]![0].query).toContain('censimento arboreo');
  expect(plan.budget.creditsCharged).toBe(9);
  expect(plan.diagnostics).toMatchObject({ webQueries: 1, webPages: 2 });
  const stored = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id: plan.id } });
  expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: stored.creditHoldId! } })).status).toBe('SETTLED');
});
it('stops before an unaffordable web operation while keeping the partial preview', async () => {
  const plan = await search(1);
  expect(plan.coverage.missing).toContain('trees');
  expect(provider.search).not.toHaveBeenCalled();
  expect(plan.budget.creditsCharged).toBe(1);
  expect(plan.diagnostics.stopReason).toBe('discovery_budget_exhausted');
  expect(plan.diagnostics.registryVerificationLimit).toBe(144);
});
it('reserves bounded fallback verifications when a large registry cannot fill the gap', async () => {
  const parent = await prisma.catalogRecord.findFirstOrThrow({ where: { externalId: 'fixture-01' } });
  await prisma.catalogRecord.createMany({ data: Array.from({ length: 150 }, (_, i) => ({ dataSourceId: parent.dataSourceId,
    dataSourceEndpointId: parent.dataSourceEndpointId, externalId: `bad-tree-${i}`, title: `Tree inventory unavailable ${i}`,
    keywords: [], bbox: [0, 0, 3, 3], metadata: { license: 'Unknown', distributions: [{ id: `bad-tree-${i}`,
      protocol: 'WFS', url: 'local-test://unavailable', typeName: `bad-tree-${i}`, estimatedBytes: 1 }] } })) });
  const plan = await search(9);
  expect(plan.coverage.complete).toBe(true);
  expect(plan.diagnostics).toMatchObject({ registryVerificationLimit: 120, verificationLimitReached: true,
    verified: 121, webQueries: 1, webPages: 2 });
  expect(provider.fetchPage).toHaveBeenCalledTimes(2);
  expect(plan.budget.creditsCharged).toBe(9);
  const stored = await prisma.discoveryPlan.findUniqueOrThrow({ where: { id: plan.id } });
  expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: stored.creditHoldId! } })).status).toBe('SETTLED');
});
