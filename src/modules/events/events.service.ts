import { badRequest } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenContent } from '../../core/privacy.js';
import type { UserContext } from '../auth/auth.types.js';
import type { EventsRepository } from './events.repository.js';

export function createEventsService(deps: { repo: EventsRepository }) {
  const { repo } = deps;

  return {
    async ingest(user: UserContext, events: Array<Record<string, unknown>>): Promise<{ accepted: number }> {
      if (events.some((event) => hasForbiddenContent(event))) {
        throw badRequest('Events must be metadata-only', 'event_content_forbidden');
      }
      await repo.createMany(
        events.map((event) => ({
          userId: user.id,
          type: String(event.type),
          provider: event.provider ? String(event.provider) : undefined,
          model: event.model ? String(event.model) : undefined,
          tokens: typeof event.tokens === 'number' ? event.tokens : undefined,
          toolName: event.toolName ? String(event.toolName) : undefined,
          tier: user.tier,
          installId: event.installId ? String(event.installId) : undefined,
          metadata: toJsonValue(event.metadata ?? {}),
        })),
      );
      return { accepted: events.length };
    },
  };
}

export type EventsService = ReturnType<typeof createEventsService>;
