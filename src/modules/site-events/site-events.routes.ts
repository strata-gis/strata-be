import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import { SiteEventBody, SiteEventResponse } from './site-events.schema.js';
import type { SiteEventsService } from './site-events.service.js';

const publicRateLimit = { rateLimit: { max: 60, timeWindow: '1 minute' } };

export function createSiteEventsRoutes(deps: { siteEventsService: SiteEventsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post(
      '/site-events',
      {
        config: publicRateLimit,
        schema: {
          tags: ['site-events'],
          summary: 'Count an anonymous marketing-site download click. No email, cookie, or desktop client.',
          body: SiteEventBody,
          response: {
            200: SiteEventResponse,
            ...errorResponses,
          },
        },
      },
      async (request) => deps.siteEventsService.record({
        source: request.body.source,
        platform: request.body.platform,
      }),
    );
  };
}
