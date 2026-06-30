import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { EventsService } from './events.service.js';
import { EventsBody, EventsResponse } from './events.schema.js';

export function createEventsRoutes(deps: { eventsService: EventsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post(
      '/events',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['events'],
          summary: 'Ingest metadata-only client analytics events',
          security: [{ bearerAuth: [] }],
          body: EventsBody,
          response: { 200: EventsResponse, ...errorResponses },
        },
      },
      async (request) => deps.eventsService.ingest(request.user, request.body.events),
    );
  };
}
