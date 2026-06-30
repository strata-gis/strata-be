import type { Prisma, Tier } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface EventInput {
  userId?: string;
  type: string;
  provider?: string;
  model?: string;
  tokens?: number;
  toolName?: string;
  tier?: Tier;
  installId?: string;
  metadata?: Prisma.InputJsonValue;
}

export function createEventsRepository(prisma: Database) {
  return {
    createMany(events: EventInput[]) {
      return prisma.event.createMany({ data: events });
    },
  };
}

export type EventsRepository = ReturnType<typeof createEventsRepository>;
