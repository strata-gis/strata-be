import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProviderHealthCheck } from '../../src/modules/gateway/gateway.provider-health.js';

afterEach(() => vi.unstubAllGlobals());
describe('managed provider balance monitoring', () => {
  it.each([
    [100, 20, null, false], [25, 20, null, true], [100, 20, 2, true],
  ])('checks account and key budgets without purchases', async (credits, usage, remaining, low) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ data: { total_credits: credits, total_usage: usage } }))
      .mockResolvedValueOnce(Response.json({ data: { limit_remaining: remaining } }));
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.fn(), warn = vi.fn(), clearFunding = vi.fn(async () => undefined);
    await createProviderHealthCheck({ apiKey: 'synthetic', log, warn, clearFunding })();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://openrouter.ai/api/v1/credits', 'https://openrouter.ai/api/v1/key',
    ]);
    expect(low ? warn : log).toHaveBeenCalledWith(expect.objectContaining({
      event: low ? 'managed_provider_balance_low' : 'managed_provider_balance', balanceUsd: credits! - usage!,
    }), expect.any(String));
    expect(low ? log : warn).not.toHaveBeenCalled();
    if (low) expect(clearFunding).not.toHaveBeenCalled();
    else expect(clearFunding).toHaveBeenCalledTimes(1);
  });
  it('alerts and lets the scheduler retry a failed check', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    const warn = vi.fn();
    await expect(createProviderHealthCheck({ apiKey: 'synthetic', log: vi.fn(), warn })()).rejects.toThrow('503');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'managed_provider_balance_check_failed' }), expect.any(String));
  });
});
