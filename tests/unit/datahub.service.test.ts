import { describe, expect, it, vi } from 'vitest';
import { creditsForArtifact, createDataHubService, estimateExtractHoldCredits } from '../../src/modules/datahub/datahub.service.js';

const user = { id: 'user-1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as const;

function serviceWith(overrides: Record<string, unknown> = {}) {
  const repo = {
    findSourceMatches: vi.fn().mockResolvedValue([{
      id: 'source-1',
      name: 'Regione Lombardia',
      kind: 'regional_geoportal',
      territory: 'Lombardia',
      license: 'IODL-2.0',
      attribution: 'Regione Lombardia',
      trustLevel: 'OFFICIAL',
      endpoints: [{
        id: 'endpoint-1',
        url: 'https://geo.example.test/wfs',
        protocol: 'WFS',
      }],
      catalogRecords: [],
    }]),
  };
  const creditsService = {
    resolveAccountId: vi.fn().mockResolvedValue('account-1'),
    hold: vi.fn().mockResolvedValue('hold-1'),
    settle: vi.fn(),
    release: vi.fn(),
  };
  const fallbackSearch = {
    search: vi.fn().mockResolvedValue({
      items: [{
        title: 'Fallback',
        url: 'https://fallback.example.test/data',
        snippet: 'fallback item',
      }],
    }),
  };
  const service = createDataHubService({
    repo,
    storage: {},
    taskQueue: {},
    creditsService,
    featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(true) },
    pricingRepo: { findToolPrice: vi.fn().mockResolvedValue({ credits: 1 }) },
    eventsService: { ingest: vi.fn() },
    fallbackSearch,
    artifactTtlSeconds: 3600,
    ...overrides,
  } as never);
  return { service, repo, creditsService, fallbackSearch };
}

describe('Data Hub service algorithms', () => {
  it('estimates bbox holds and charges artifacts by rounded MiB', () => {
    expect(estimateExtractHoldCredits([9, 45, 9.1, 45.1], 2)).toBe(2);
    expect(estimateExtractHoldCredits([-180, -90, 180, 90], 2)).toBe(4096);
    expect(creditsForArtifact(1, 2)).toBe(2);
    expect(creditsForArtifact(1024 * 1024 + 1, 2)).toBe(4);
  });

  it('returns registry results first and uses fallback only for remaining capacity', async () => {
    const { service, creditsService, fallbackSearch } = serviceWith();
    const result = await service.search(user as never, { query: 'Lombardia', limit: 2, trustedOnly: false });
    expect(result.items.map((item) => item.title)).toEqual(['Regione Lombardia', 'Fallback']);
    expect(result.items[0]).toMatchObject({
      trustLevel: 'official',
      license: 'IODL-2.0',
      registryFirst: true,
      serviceUri: 'https://geo.example.test/wfs',
    });
    expect(fallbackSearch.search).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }));
    expect(creditsService.settle).toHaveBeenCalledWith('hold-1', 1);
  });

  it('enqueues harvest when a matched source has no catalog records', async () => {
    const harvestService = { enqueueMissing: vi.fn().mockResolvedValue(undefined) };
    const { service } = serviceWith({ harvestService });
    await service.search(user as never, { query: 'Lombardia', territory: 'Lombardia' });
    expect(harvestService.enqueueMissing).toHaveBeenCalled();
  });

  it('releases the credit hold if both registry and fallback fail', async () => {
    const { service, creditsService } = serviceWith({
      repo: { findSourceMatches: vi.fn().mockResolvedValue([]) },
      fallbackSearch: { search: vi.fn().mockRejectedValue(new Error('offline')) },
    });
    await expect(service.search(user as never, { query: 'roads' })).rejects.toMatchObject({
      code: 'datahub_search_failed',
    });
    expect(creditsService.release).toHaveBeenCalledWith('hold-1');
  });

  it('queues HTTP zip extracts and rejects the geojson format on those endpoints', async () => {
    const taskQueue = { enqueue: vi.fn() };
    const repo = {
      findEndpoint: vi.fn().mockResolvedValue({
        id: 'endpoint-zip',
        protocol: 'HTTP',
        url: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip',
      }),
      createJob: vi.fn().mockResolvedValue({
        id: 'job-zip',
        status: 'QUEUED',
        createdAt: new Date('2026-08-22T10:00:00Z'),
      }),
    };
    const creditsService = {
      resolveAccountId: vi.fn().mockResolvedValue('account-1'),
      hold: vi.fn().mockResolvedValue('hold-zip'),
      settle: vi.fn(),
      release: vi.fn(),
    };
    const { service } = serviceWith({
      repo,
      taskQueue,
      creditsService,
    });

    await expect(service.requestExtract(user as never, {
      endpointId: 'endpoint-zip',
      typeName: 'LOMBARDIA.zip',
      bbox: [10.4, 44.9, 10.5, 45.0],
      format: 'geojson',
    })).rejects.toMatchObject({ code: 'unsupported_format', statusCode: 403 });
    expect(creditsService.hold).not.toHaveBeenCalled();

    const queued = await service.requestExtract(user as never, {
      endpointId: 'endpoint-zip',
      typeName: 'LOMBARDIA.zip',
      bbox: [10.4, 44.9, 10.5, 45.0],
      format: 'zip',
    });
    expect(queued).toMatchObject({ id: 'job-zip', format: 'zip' });
    expect(creditsService.hold).toHaveBeenCalledWith('account-1', 512, expect.anything());
    expect(repo.createJob).toHaveBeenCalledWith(expect.objectContaining({
      format: 'ZIP',
      creditHoldId: 'hold-zip',
    }));
    expect(taskQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'datahub-extract',
      payload: { jobId: 'job-zip', typeName: 'LOMBARDIA.zip' },
    }));
  });

  it('enforces plan gating before reserving extraction credits', async () => {
    const { service, creditsService } = serviceWith({
      featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(false) },
    });
    await expect(service.requestExtract(user as never, {
      endpointId: 'endpoint-1',
      typeName: 'roads',
      bbox: [9, 45, 10, 46],
      format: 'geojson',
    })).rejects.toMatchObject({ code: 'tool_not_allowed', statusCode: 403 });
    expect(creditsService.hold).not.toHaveBeenCalled();
  });
});
