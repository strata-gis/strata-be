import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { utcDay } from '../../src/modules/site-events/site-events.schema.js';
import { createSiteEventsService } from '../../src/modules/site-events/site-events.service.js';

describe('site events', () => {
  it('counts one guide download on the UTC day', async () => {
    const increment = vi.fn(async () => {});
    const service = createSiteEventsService({ repo: { increment } });
    const now = new Date('2026-12-09T23:40:00.000Z');

    await expect(service.record({ source: 'guide', platform: 'macos', now })).resolves.toEqual({ ok: true });
    expect(utcDay(now)).toBe('2026-12-09');
    expect(increment).toHaveBeenCalledWith({ day: '2026-12-09', source: 'guide', platform: 'macos' });
  });

  it('rejects an origin outside the marketing pages', async () => {
    const increment = vi.fn(async () => {});
    const service = createSiteEventsService({ repo: { increment } });

    await expect(service.record({ source: 'desktop', platform: 'macos' })).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 400 && error.code === 'site_event_invalid',
    );
    expect(increment).not.toHaveBeenCalled();
  });
});
