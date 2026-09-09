import { expect, it } from 'vitest';
import { createDiscoveryRepository } from '../../src/modules/discovery/discovery.repository.js';
import type { DiscoveryCandidate } from '../../src/modules/discovery/discovery.candidates.js';
import { app, prisma, token, taskQueue, brief } from './discovery.fixture.js';
it('retains selectable verified candidates after a later search-provider failure', async () => {
  const headers = { authorization: `Bearer ${token}` };
  const first = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers: { ...headers, 'idempotency-key': 'partial-source' },
    payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
  await taskQueue.drain(app);
  const source = await prisma.discoveryCandidate.findFirstOrThrow({ where: { planId: first.json().id } });
  const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers: { ...headers, 'idempotency-key': 'partial-target' },
    payload: { brief, maxCredits: 1, agent_mode: 'auto_edit' } });
  const id = created.json().id;
  const repo = createDiscoveryRepository(prisma);
  const step = await prisma.discoveryStep.findFirstOrThrow({ where: { planId: id, key: 'search' } });
  const lease = (await repo.claimStep(step.id))!;
  await repo.saveCandidates(id, [source.data as unknown as DiscoveryCandidate], { id: step.id, token: lease });
  await repo.finishPlan(id, { complete: false, missing: ['basemap'] }, 'Synthetic fallback provider unavailable', { id: step.id, token: lease });
  await repo.finishStep(step.id, lease, { completed: true });
  const preview = (await app.inject({ url: `/v1/discovery/plans/${id}`, headers })).json();
  expect(preview.status).toBe('PARTIAL');
  expect(preview.error).toContain('unavailable');
  const run = await app.inject({ method: 'POST', url: '/v1/discovery/runs', headers: { ...headers, 'idempotency-key': 'partial-selection' },
    payload: { planId: id, planVersion: 1, maxCredits: 0, selection: [{ candidateId: preview.candidates[0].id, mode: 'service' }], agent_mode: 'auto_edit' } });
  expect(run.statusCode, run.body).toBe(202);
  await taskQueue.drain(app);
  const delivered = (await app.inject({ url: `/v1/discovery/runs/${run.json().id}`, headers })).json();
  expect(delivered.status).toBe('SUCCEEDED');
  expect(delivered.coverage.complete).toBe(false);
  expect(delivered.budget.creditsCharged).toBe(0);
});
