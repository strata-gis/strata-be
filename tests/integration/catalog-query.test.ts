import { beforeEach, expect, it, vi } from 'vitest';
import { prisma } from './discovery.fixture.js';
import { createCatalogQueryRepository } from '../../src/modules/datahub/catalog-query.repository.js';
import { createCatalogQueryService } from '../../src/modules/datahub/catalog-query.service.js';
import { catalogQueryKey, type CatalogQueryInput } from '../../src/modules/datahub/catalog-query.types.js';
import type { HarvestedRecord } from '../../src/modules/datahub/connectors/catalog.types.js';
import { applyRegistryOverrides } from '../../src/modules/datahub/registry-overrides.repository.js';
import { createDataHubRepository } from '../../src/modules/datahub/datahub.repository.js';

let input: CatalogQueryInput & { sourceId: string };
const first = { url: 'https://catalog.example.test/search' };
const record: HarvestedRecord = { externalId: 'synthetic', title: 'Public parks', keywords: [], distributions: [] };
beforeEach(async () => {
  await prisma.catalogQuery.deleteMany();
  const user = await prisma.user.findFirstOrThrow();
  const source = await prisma.dataSource.findFirstOrThrow({ include: { endpoints: true } });
  input = { userId: user.id, sourceId: source.id, endpointId: source.endpoints[0]!.id,
    endpointUrl: 'https://catalog.example.test/api/3', protocol: 'CKAN', profileId: 'public_green_trees', profileVersion: 1 };
});
const ckan = (count: number, results: unknown[]) => Response.json({ success: true, result: { count, results } });
it('coalesces concurrent requests and caches successful empty searches for 24 hours', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => ckan(0, []));
  const search = createCatalogQueryService(createCatalogQueryRepository(prisma), fetcher);
  const results = await Promise.all([search(input), search(input)]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(results.map((r) => r.cached).sort()).toEqual([false, true]);
  expect((await search(input)).recordCount).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const state = await prisma.catalogQuery.findUniqueOrThrow({ where: { key: results[0]!.queryKey } });
  expect(state.expiresAt!.getTime() - Date.now()).toBeGreaterThan(86_300_000);
});
it('separates user, workspace, AOI, query, collections and profile versions', () => {
  const keys = [input, { ...input, userId: 'other' }, { ...input, workspaceId: 'other' },
    { ...input, bbox: [1, 1, 2, 2] }, { ...input, datasetQuery: 'trees' }, { ...input, collections: ['optical'] },
    { ...input, profileVersion: 2 }, { ...input, endpointVersion: '2' }].map(catalogQueryKey);
  expect(new Set(keys).size).toBe(keys.length);
});
it('commits membership and cursor atomically, then fences a crashed worker', async () => {
  const repo = createCatalogQueryRepository(prisma); const key = catalogQueryKey(input);
  await repo.claimCatalogQuery(key, input, first, 'old');
  const next = { url: `${first.url}?page=2` };
  await repo.checkpointCatalogQuery(key, 'old', { ...input, records: [record], next });
  await expect(repo.checkpointCatalogQuery(key, 'old', { ...input, records: [
    { ...record, externalId: 'rolled-back' }, { ...record, externalId: 'invalid', title: null as unknown as string },
  ] })).rejects.toThrow();
  expect(await prisma.catalogRecord.count({ where: { externalId: 'rolled-back' } })).toBe(0);
  expect((await repo.findCatalogQuery(key))!.nextRequest).toEqual(next);
  await prisma.catalogQuery.update({ where: { key }, data: { leaseUntil: new Date(0) } });
  const recovered = await repo.claimCatalogQuery(key, input, first, 'new');
  expect(recovered.state.nextRequest).toEqual(next);
  await expect(repo.checkpointCatalogQuery(key, 'old', { ...input, records: [] })).rejects.toThrow('lease lost');
  await repo.checkpointCatalogQuery(key, 'new', { ...input, records: [record] });
  await repo.finishCatalogQuery(key, 'new', 'SUCCEEDED');
  expect(await prisma.catalogQueryRecord.count({ where: { queryKey: key } })).toBe(1);
});
it('retains partial cursors for five minutes and resumes without repeating pages', async () => {
  const repo = createCatalogQueryRepository(prisma); const key = catalogQueryKey(input);
  await repo.claimCatalogQuery(key, input, first, 'worker');
  const next = { url: `${first.url}?page=2` };
  await repo.checkpointCatalogQuery(key, 'worker', { ...input, records: [record], next });
  await repo.finishCatalogQuery(key, 'worker', 'PARTIAL');
  expect((await repo.claimCatalogQuery(key, input, first, 'new')).acquired).toBe(false);
  await prisma.catalogQuery.update({ where: { key }, data: { expiresAt: new Date(0) } });
  const fetcher = vi.fn<typeof fetch>(async () => ckan(0, []));
  const result = await createCatalogQueryService(repo, fetcher)(input);
  expect(fetcher.mock.calls[0]![0]).toBe(next.url);
  expect(result).toMatchObject({ status: 'SUCCEEDED', recordCount: 1, pageCount: 2 });
});
it('backs off failed queries instead of harvesting the same failure repeatedly', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response('', { status: 503 }));
  const search = createCatalogQueryService(createCatalogQueryRepository(prisma), fetcher);
  expect((await search(input)).status).toBe('FAILED');
  expect((await search(input)).cached).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('persists and follows STAC POST continuations including the request body', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ type: 'FeatureCollection', features: [],
    links: [{ rel: 'next', href: '/search', method: 'POST', body: { token: 'next-synthetic', collections: ['trees'] } }] }))
    .mockResolvedValueOnce(Response.json({ type: 'FeatureCollection', features: [], links: [] }));
  const result = await createCatalogQueryService(createCatalogQueryRepository(prisma), fetcher)({ ...input, protocol: 'STAC' });
  expect(result.status).toBe('SUCCEEDED');
  expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ token: 'next-synthetic', collections: ['trees'] }) });
});
it('quarantines only the invalid endpoint and preserves another valid distribution', async () => {
  const source = await prisma.dataSource.create({ data: { slug: 'istat', name: 'Synthetic statistics', kind: 'test',
    territory: 'Synthetic', license: 'CC-BY-4.0', attribution: 'Synthetic', trustLevel: 'OFFICIAL', endpoints: { create: [
      { url: 'https://gisportal.istat.it/server/services', protocol: 'WFS' },
      { url: 'https://catalog.example.test/valid', protocol: 'WFS' },
    ] } }, include: { endpoints: true } });
  await applyRegistryOverrides(prisma);
  const repo = createDataHubRepository(prisma);
  expect(await repo.findHarvestableEndpoint(source.endpoints.find((e) => e.url.includes('gisportal'))!.id)).toBeNull();
  expect(await repo.findHarvestableEndpoint(source.endpoints.find((e) => e.url.includes('example.test'))!.id)).not.toBeNull();
});
