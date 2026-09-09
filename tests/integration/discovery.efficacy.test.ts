import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { DiscoveryPlanResponse, DiscoverySelectedRunResponse } from '../../src/modules/discovery/discovery.preview-schema.js';
import { DiscoveryJobResponse } from '../../src/modules/discovery/discovery.schema.js';
import { readZipEntries } from '../../src/core/zip.js';
import type { DiscoveryCandidate } from '../../src/modules/discovery/discovery.candidates.js';
import { app, prisma, token, taskQueue, files, brief } from './discovery.fixture.js';
import { expectedProfiles, fixtures, seedEfficacyCatalog } from './discovery.efficacy.fixture.js';

type ProfileId = keyof typeof expectedProfiles;
beforeEach(async () => { await seedEfficacyCatalog(prisma); });
const headers = () => ({ authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() });
async function preview(profile: ProfileId) {
  const created = await app.inject({ method: 'POST', url: '/v1/discovery/plans', headers: headers(),
    payload: { brief: { ...brief, territory: 'Synthetic region', workflow: 'verde_urbano', profile, layerTypes: [] }, maxCredits: 1, agent_mode: 'auto_edit' } });
  expect(created.statusCode, created.body).toBe(202);
  await taskQueue.drain(app);
  const response = await app.inject({ url: `/v1/discovery/plans/${created.json().id}`, headers: headers() });
  expect(response.statusCode).toBe(200);
  const result: unknown = response.json();
  expect(Value.Check(DiscoveryPlanResponse, result)).toBe(true);
  if (!Value.Check(DiscoveryPlanResponse, result)) throw new Error('Invalid preview contract');
  return result;
}

describe('discovery efficacy through real Fastify, PostgreSQL, workers and GDAL', () => {
  for (const profile of Object.keys(expectedProfiles) as ProfileId[]) {
    it(`${profile}: park boundaries cannot replace the required administrative boundary`, async () => {
      await prisma.catalogRecord.updateMany({ where: { externalId: 'fixture-01' }, data: { title: 'Public parks boundaries' } });
      const plan = await preview(profile);
      expect(plan.coverage).toMatchObject({ complete: false, missing: ['boundary'] });
    });
    it(`${profile}: finds every required theme and delivers exactly the approved datasets`, async () => {
      const plan = await preview(profile);
      expect(plan.coverage).toMatchObject({ complete: true, covered: [...expectedProfiles[profile]], missing: [] });
      const candidates = plan.candidates as unknown as Array<DiscoveryCandidate & { id: string }>;
      expect(candidates.some(c => c.title.includes('Referendum') || c.title.includes('Impianti') || c.title.includes('Nascite'))).toBe(false);
      const selected = candidates.filter(c => c.requirements.some(r => (expectedProfiles[profile] as readonly string[]).includes(r)));
      expect(selected).toHaveLength(expectedProfiles[profile].length);
      const body = { planId: plan.id, planVersion: plan.version, maxCredits: 10, agent_mode: 'auto_edit',
        selection: selected.map(c => ({ candidateId: c.id, mode: c.modes.includes('file') ? 'file' : 'service' })) };
      const request = { method: 'POST' as const, url: '/v1/discovery/runs', headers: headers(), payload: body };
      const [first, duplicate] = await Promise.all([app.inject(request), app.inject(request)]);
      expect(first.statusCode, first.body).toBe(202);
      expect(duplicate.json().id).toBe(first.json().id);
      expect(Value.Check(DiscoverySelectedRunResponse, first.json())).toBe(true);
      await taskQueue.drain(app);
      const read = await app.inject({ url: `/v1/discovery/runs/${first.json().id}`, headers: headers() });
      expect(Value.Check(DiscoveryJobResponse, read.json())).toBe(true);
      expect(read.json()).toMatchObject({ status: 'SUCCEEDED', coverage: { complete: true }, budget: { reservedCredits: 0 } });
      const run = await prisma.discoveryRun.findUniqueOrThrow({ where: { id: first.json().id } });
      const entries = readZipEntries(files.get(run.storagePath!)!);
      const manifest = JSON.parse(entries.find(e => e.name === 'manifest.json')!.data.toString()) as {
        layers: Array<{ title: string; mode: string; nativeCrs: string; featureCount?: number }>; files: Array<{ path: string }>;
      };
      expect(manifest.layers.map(l => l.title).sort()).toEqual(selected.map(c => c.title).sort());
      expect(new Set(manifest.files.map(f => f.path)).size).toBe(manifest.files.length);
      expect(manifest.layers.filter(l => l.mode === 'file').every(l => l.nativeCrs === 'EPSG:4326' && l.featureCount === 1)).toBe(true);
      expect(await prisma.creditLedger.count({ where: { refId: run.id, type: 'DEBIT' } })).toBe(1);
      expect((await prisma.creditHold.findUniqueOrThrow({ where: { id: run.creditHoldId! } })).status).toBe('SETTLED');
    });
    for (const missing of expectedProfiles[profile]) {
      it(`${profile}: never reports complete when ${missing} is absent`, async () => {
        const fixture = fixtures.find(([, theme]) => theme === missing)!;
        await prisma.catalogRecord.deleteMany({ where: { externalId: `fixture-${fixture[0]}` } });
        const plan = await preview(profile);
        expect(plan.coverage).toMatchObject({ complete: false, missing: [missing] });
      });
    }
    for (const defect of ['license', 'extent', 'availability', 'expired'] as const) {
      it(`${profile}: rejects a ${defect} gap as evidence of complete coverage`, async () => {
        const id = profile === 'public_green_trees' ? 'fixture-03' : 'fixture-08';
        const record = await prisma.catalogRecord.findFirstOrThrow({ where: { externalId: id } });
        const metadata = record.metadata as { distributions: Array<Record<string, unknown>>; license?: string };
        if (defect === 'license') metadata.license = 'Unspecified';
        if (defect === 'availability') {
          metadata.distributions[0]!.protocol = 'REFERENCE';
          metadata.distributions[0]!.url = 'https://example.invalid/reference';
        }
        await prisma.catalogRecord.update({ where: { id: record.id }, data: {
          metadata, ...(defect === 'extent' ? { bbox: [50, 50, 51, 51] } : {}),
          ...(defect === 'expired' ? { expiresAt: new Date(0) } : {}),
        } });
        const plan = await preview(profile);
        expect(plan.coverage).toMatchObject({ complete: false, missing: [profile === 'public_green_trees' ? 'trees' : 'thermal'] });
      });
    }
  }
  it('regression: retrieves the supported English alias Public parks', async () => {
    await prisma.catalogRecord.updateMany({ where: { externalId: 'fixture-02' }, data: { title: 'Public parks' } });
    const plan = await preview('public_green_trees');
    expect(plan.coverage).toMatchObject({ complete: true });
  });
});
