import { badRequest } from '../../core/errors.js';
import {
  isSiteEventPlatform,
  isSiteEventSource,
  utcDay,
  type SiteEventPlatform,
  type SiteEventSource,
} from './site-events.schema.js';

export interface SiteEventWriter {
  increment(input: { day: string; source: SiteEventSource; platform: SiteEventPlatform }): Promise<void>;
}

export function createSiteEventsService(deps: { repo: SiteEventWriter }) {
  return {
    async record(input: { source: string; platform: string; now?: Date }): Promise<{ ok: true }> {
      if (!isSiteEventSource(input.source) || !isSiteEventPlatform(input.platform)) {
        throw badRequest('Origine o sistema non validi.', 'site_event_invalid');
      }
      await deps.repo.increment({
        day: utcDay(input.now ?? new Date()),
        source: input.source,
        platform: input.platform,
      });
      return { ok: true };
    },
  };
}

export type SiteEventsService = ReturnType<typeof createSiteEventsService>;
