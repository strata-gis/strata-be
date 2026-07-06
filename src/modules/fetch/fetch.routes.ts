import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { ErrorResponse, errorResponses } from '../../core/schemas.js';
import { WebFetchBody, WebFetchResponse } from './fetch.schema.js';
import type { FetchService } from './fetch.service.js';

export function createFetchRoutes(deps: { fetchService: FetchService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/tools/web-fetch', {
      preHandler: app.authenticate,
      schema: {
        tags: ['tools'],
        summary: 'Fetch a web page as markdown for the managed agent (credits metered)',
        security: [{ bearerAuth: [] }],
        body: WebFetchBody,
        response: { 200: WebFetchResponse, 502: ErrorResponse, ...errorResponses },
      },
    }, async (request) => deps.fetchService.webFetch(request.user, request.body));
  };
}
