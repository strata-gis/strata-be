import { describe, expect, it, vi } from 'vitest';
import { createTreesService } from '../../src/modules/trees/trees.service.js';
import { createLocalTestTreesRunner } from '../../src/modules/trees/trees.pipeline.js';

const user = { id: 'user-1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as const;

function serviceWith(overrides: Record<string, unknown> = {}) {
  const repo = {
    findHttpEndpointBySourceSlug: vi.fn().mockResolvedValue({
      id: 'endpoint-ade',
      url: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip',
      dataSource: { id: 'source-ade', name: 'AdE Lombardia', license: 'CC-BY-4.0', attribution: 'AdE', trustLevel: 'OFFICIAL' },
    }),
    createJob: vi.fn().mockResolvedValue({
      id: 'job-trees',
      status: 'QUEUED',
      createdAt: new Date('2026-08-22T14:00:00Z'),
    }),
  };
  const creditsService = {
    resolveAccountId: vi.fn().mockResolvedValue('account-1'),
    hold: vi.fn().mockResolvedValue('hold-trees'),
    settle: vi.fn(),
    release: vi.fn(),
  };
  const taskQueue = { enqueue: vi.fn() };
  const service = createTreesService({
    repo,
    storage: {},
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
  return { service, repo, creditsService, taskQueue };
}

describe('Trees detect service', () => {
  it('queues a Lombardy detection job against the AdE zip endpoint', async () => {
    const { service, repo, taskQueue, creditsService } = serviceWith();
    const queued = await service.requestDetect(user as never, {
      bbox: [10.4, 44.9, 10.5, 45.0],
      region: 'lombardia',
      format: 'geojson',
    });
    expect(queued).toMatchObject({ id: 'job-trees', format: 'geojson' });
    expect(repo.findHttpEndpointBySourceSlug).toHaveBeenCalledWith('agenzia-entrate-catasto-lombardia');
    expect(repo.createJob).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'TREES_DETECT',
      format: 'GEOJSON',
    }));
    expect(taskQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'trees-detect',
      payload: { jobId: 'job-trees', region: 'lombardia' },
    }));
    expect(creditsService.hold).toHaveBeenCalled();
  });

  it('enforces plan gating before reserving detection credits', async () => {
    const { service, creditsService } = serviceWith({
      featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(false) },
    });
    await expect(service.requestDetect(user as never, {
      bbox: [10.4, 44.9, 10.5, 45.0],
      region: 'lombardia',
      format: 'geojson',
    })).rejects.toMatchObject({ code: 'tool_not_allowed', statusCode: 403 });
    expect(creditsService.hold).not.toHaveBeenCalled();
  });
});
