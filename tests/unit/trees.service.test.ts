import { describe, expect, it, vi } from 'vitest';
import { createTreesService } from '../../src/modules/trees/trees.service.js';
import { createLocalTestTreesRunner } from '../../src/modules/trees/trees.pipeline.js';
import { isAppError } from '../../src/core/errors.js';

const user = { id: 'user-1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as const;
const milan = [9.15, 45.44, 9.22, 45.50];

function serviceWith(overrides: Record<string, unknown> = {}) {
  const repo = {
    findHttpEndpointBySourceSlug: vi.fn().mockResolvedValue({
      id: 'endpoint-ade',
      url: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip',
      dataSource: { id: 'source-ade', name: 'AdE Lombardia', license: 'CC-BY-4.0', attribution: 'AdE', trustLevel: 'OFFICIAL' },
    }),
    findEndpointBySourceSlug: vi.fn().mockResolvedValue({
      id: 'endpoint-wfs',
      url: 'https://example.test/wfs',
      dataSource: { id: 'source-ade-wfs', name: 'AdE WFS', license: 'CC-BY-4.0', attribution: 'AdE', trustLevel: 'OFFICIAL' },
    }),
    createJob: vi.fn().mockResolvedValue({
      id: 'job-trees',
      status: 'QUEUED',
      createdAt: new Date('2026-08-22T14:00:00Z'),
    }),
    markJobRunning: vi.fn().mockResolvedValue({ count: 1 }),
    findJobForProcessing: vi.fn().mockResolvedValue({
      id: 'job-trees',
      userId: 'user-1',
      bbox: milan,
      creditHoldId: 'hold-trees',
      dataSourceEndpoint: { url: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip' },
    }),
    completeJob: vi.fn().mockResolvedValue({}),
    findJobForUser: vi.fn(),
  };
  const creditsService = {
    resolveAccountId: vi.fn().mockResolvedValue('account-1'),
    hold: vi.fn().mockResolvedValue('hold-trees'),
    settle: vi.fn(),
    release: vi.fn(),
  };
  const storage = { put: vi.fn(), signedUrl: vi.fn().mockResolvedValue('https://download.example.test/trees.geojson') };
  const taskQueue = { enqueue: vi.fn() };
  const service = createTreesService({
    repo,
    storage,
    taskQueue,
    creditsService,
    featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(true) },
    pricingRepo: { findToolPrice: vi.fn().mockResolvedValue({ credits: 1 }) },
    eventsService: { ingest: vi.fn() },
    artifactTtlSeconds: 3600,
    pipelineRunner: createLocalTestTreesRunner(),
    pipelineMode: 'local-test',
    ...overrides,
  } as never);
  return { service, repo, creditsService, taskQueue, storage };
}

describe('Trees detect service', () => {
  it('queues a detection job against the resolved AdE cadastre endpoint', async () => {
    const { service, repo, taskQueue, creditsService } = serviceWith();
    const queued = await service.requestDetect(user as never, {
      bbox: milan,
      format: 'geojson',
    });
    expect(queued).toMatchObject({ id: 'job-trees', format: 'geojson', region: 'lombardia' });
    expect(repo.findHttpEndpointBySourceSlug).toHaveBeenCalledWith('agenzia-entrate-catasto-lombardia');
    expect(repo.createJob).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'TREES_DETECT',
      format: 'GEOJSON',
    }));
    expect(taskQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'trees-detect',
      payload: expect.objectContaining({
        jobId: 'job-trees',
        region: 'lombardia',
        cadastreZipUrl: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip',
        cadastreWfsUrl: 'https://example.test/wfs',
      }),
    }));
    expect(creditsService.hold).toHaveBeenCalled();
  });

  it('passes cadastre WFS and zip URLs into the detection task', async () => {
    const { service, taskQueue } = serviceWith();
    await service.requestDetect(user as never, { bbox: milan, format: 'geojson' });
    const payload = taskQueue.enqueue.mock.calls[0][0].payload;
    expect(payload.cadastreZipUrl).toContain('LOMBARDIA.zip');
    expect(payload.cadastreWfsUrl).toBe('https://example.test/wfs');
    expect(payload.cadastreWfsTypeName).toBe('CP.CadastralParcel');
    expect(payload.imageryClass).toBe('basemap_fallback');
  });

  it('persists a quality report on a succeeded detection job', async () => {
    const { service, repo, storage } = serviceWith();
    await service.processDetect({ jobId: 'job-trees', region: 'lombardia' });
    expect(storage.put).toHaveBeenCalled();
    expect(repo.completeJob).toHaveBeenCalledWith(expect.objectContaining({
      quality: expect.objectContaining({
        precisionClass: 'method_declared',
        confidenceKind: 'placeholder',
        counts: expect.objectContaining({ kept: 2 }),
      }),
    }));
  });

  it('enforces plan gating before reserving detection credits', async () => {
    const { service, creditsService } = serviceWith({
      featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(false) },
    });
    await expect(service.requestDetect(user as never, {
      bbox: milan,
      format: 'geojson',
    })).rejects.toMatchObject({ code: 'tool_not_allowed', statusCode: 403 });
    expect(creditsService.hold).not.toHaveBeenCalled();
  });

  it('rejects a bbox outside Italy', async () => {
    const { service } = serviceWith();
    try {
      await service.requestDetect(user as never, { bbox: [2.2, 48.8, 2.3, 48.9], format: 'geojson' });
      throw new Error('expected region_not_inferred');
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('region_not_inferred');
    }
  });
});
