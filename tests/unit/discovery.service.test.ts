import { describe, expect, it, vi } from 'vitest';
import { createDiscoveryService } from '../../src/modules/discovery/discovery.service.js';

const user = { id: 'user-1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as const;

function serviceWith(overrides: Record<string, unknown> = {}) {
  const creditsService = {
    resolveAccountId: vi.fn().mockResolvedValue('account-1'),
    hold: vi.fn().mockResolvedValue('hold-1'),
    settle: vi.fn(),
    release: vi.fn(),
  };
  const service = createDiscoveryService({
    repo: { createRun: vi.fn() },
    dataHubRepo: {},
    storage: {},
    taskQueue: { enqueue: vi.fn() },
    creditsService,
    featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(true) },
    pricingRepo: { findToolPrice: vi.fn().mockResolvedValue({ credits: 1 }) },
    eventsService: { ingest: vi.fn() },
    artifactTtlSeconds: 3600,
    ...overrides,
  } as never);
  return { service, creditsService };
}

describe('discovery service', () => {
  it('resolves a complete Italian intent without asking questions', async () => {
    const { service, creditsService } = serviceWith();
    const result = await service.resolve(user as never, {
      intent: 'inquadramento urbanistico di Bologna', bbox: [1, 1, 2, 2],
    });
    expect(result).toMatchObject({
      tool: 'discovery_resolve',
      status: 'ready',
      brief: { comune: 'Bologna', territory: 'Emilia-Romagna', workflow: 'inquadramento' },
      missing: [],
      creditsCharged: 1,
    });
    expect(creditsService.settle).toHaveBeenCalledWith('hold-1', 1);
  });

  it('returns needs_clarification so the desktop agent can ask', async () => {
    const { service } = serviceWith();
    const result = await service.resolve(user as never, { intent: 'cerca fonti' });
    expect(result.status).toBe('needs_clarification');
    expect(result.questions.length).toBeGreaterThan(0);
  });

  it('rejects an incomplete brief on run', async () => {
    const { service, creditsService } = serviceWith();
    await expect(service.requestRun(user as never, {
      brief: { targetCrs: 'EPSG:25832', workflow: 'inquadramento', layerTypes: [], trustedOnly: true },
    })).rejects.toMatchObject({ code: 'discovery_brief_incomplete', statusCode: 400 });
    expect(creditsService.hold).not.toHaveBeenCalled();
  });

  it('gates discovery_run by tier before holding credits', async () => {
    const { service, creditsService } = serviceWith({
      featureFlagsService: { isToolAllowedForTier: vi.fn().mockResolvedValue(false) },
    });
    await expect(service.requestRun(user as never, {
      brief: {
        territory: 'Lombardia',
        targetCrs: 'EPSG:25832',
        workflow: 'inquadramento',
        layerTypes: ['boundary'],
        trustedOnly: true,
      },
    })).rejects.toMatchObject({ code: 'tool_not_allowed', statusCode: 403 });
    expect(creditsService.hold).not.toHaveBeenCalled();
  });
});
