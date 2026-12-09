import type { Database } from '../../core/prisma.js';
import type { SiteEventPlatform, SiteEventSource } from './site-events.schema.js';

export interface SiteEventIncrement {
  day: string;
  source: SiteEventSource;
  platform: SiteEventPlatform;
}

export function createSiteEventsRepository(prisma: Database) {
  return {
    async increment(input: SiteEventIncrement): Promise<void> {
      const day = new Date(`${input.day}T00:00:00.000Z`);
      await prisma.siteDownloadEvent.upsert({
        where: { day_source_platform: { day, source: input.source, platform: input.platform } },
        create: { day, source: input.source, platform: input.platform, count: 1 },
        update: { count: { increment: 1 } },
      });
    },
  };
}

export type SiteEventsRepository = ReturnType<typeof createSiteEventsRepository>;
