import { describe, expect, it, vi } from 'vitest';
import { createHarvestService } from '../../src/modules/datahub/harvest.service.js';
import { distribution } from '../../src/modules/datahub/connectors/catalog.types.js';
function repository(protocol = 'CKAN') {
  return { findHarvestableEndpoint: vi.fn().mockResolvedValue({ id: 'ep', dataSourceId: 'source', protocol, url: 'https://example.test/api' }),
    upsertCatalogRecord: vi.fn(), findHarvest: vi.fn(), claimHarvest: vi.fn().mockResolvedValue({ count: 1 }),
    checkpointHarvest: vi.fn().mockResolvedValue({ count: 1 }), finishHarvest: vi.fn() };
}
describe('catalog bounded recovery', () => {
  it('scopes STAC searches to the AOI without claiming a complete shared harvest', async () => {
    const repo = repository('STAC');
    const fetcher = vi.fn().mockResolvedValue(new Response('{"features":[]}'));
    const result = await createHarvestService({ repo, fetcher }).processHarvest({ endpointId: 'ep', bbox: [1, 1, 2, 2] });
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('bbox')).toBe('1,1,2,2');
    expect(result).toMatchObject({ scoped: true, status: 'SUCCEEDED', recordCount: 0 });
    expect(repo.claimHarvest).not.toHaveBeenCalled(); expect(repo.finishHarvest).not.toHaveBeenCalled();
  });
  it('separates a plan thematic CKAN query from the shared endpoint state', async () => {
    const repo = repository(); const fetcher = vi.fn().mockResolvedValue(new Response('{"result":{"count":0,"results":[]}}'));
    const query = '"alberi" OR "verde pubblico"';
    await createHarvestService({ repo, fetcher }).processHarvest({ endpointId: 'ep', datasetQuery: query });
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('q')).toBe(query);
    expect(repo.claimHarvest).not.toHaveBeenCalled(); expect(repo.finishHarvest).not.toHaveBeenCalled();
  });
  it('continues from a persisted page cursor after interruption', async () => {
    const repo = repository();
    repo.findHarvest.mockResolvedValue({ status: 'RUNNING', nextUrl: 'https://example.test/api/action/package_search?start=20', pageCount: 20, recordCount: 20 });
    const fetcher = vi.fn().mockResolvedValue(new Response('{"result":{"count":21,"results":[{"id":"last","title":"Last record"}]}}'));
    await createHarvestService({ repo, fetcher }).processHarvest({ endpointId: 'ep' });
    expect(String(fetcher.mock.calls[0]![0])).toContain('start=20');
    expect(repo.finishHarvest).toHaveBeenCalledWith('ep', expect.objectContaining({ status: 'SUCCEEDED', nextUrl: null, recordCount: 21, pageCount: 21 }));
    expect(repo.checkpointHarvest).toHaveBeenCalledWith('ep', expect.any(String), { nextUrl: null, recordCount: 21, pageCount: 21 });
  });
  it('waits for a concurrent cold harvest before returning the cached result', async () => {
    vi.useFakeTimers();
    try {
      const repo = repository(); repo.claimHarvest.mockResolvedValue({ count: 0 });
      repo.findHarvest.mockResolvedValueOnce({ status: 'RUNNING' }).mockResolvedValue({ status: 'SUCCEEDED' });
      const fetcher = vi.fn(); const pending = createHarvestService({ repo, fetcher }).processHarvest({ endpointId: 'ep' });
      await vi.advanceTimersByTimeAsync(1100);
      expect(await pending).toMatchObject({ cached: true, status: 'SUCCEEDED' });
      expect(fetcher).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('keeps known unsupported formats as references even inside a ZIP', () => {
    for (const format of ['CSV', 'JSON', 'JPEG']) expect(distribution('https://example.test/data.zip', format)?.protocol).toBe('REFERENCE');
    expect(distribution('https://example.test/data.zip', 'GeoJSON')?.protocol).toBe('HTTP');
  });
});
