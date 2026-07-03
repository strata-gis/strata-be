import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import { CatalogSearchBody, CatalogSearchResponse, WebSearchBody, WebSearchResponse } from './search.schema.js';
import type { SearchService } from './search.service.js';

export function createSearchRoutes(deps: { searchService: SearchService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/tools/web-search', {
      preHandler: app.authenticate,
      schema: {
        tags: ['tools'],
        summary: 'Run metadata-only online search for the managed agent',
        security: [{ bearerAuth: [] }],
        body: WebSearchBody,
        response: { 200: WebSearchResponse, ...errorResponses },
      },
    }, async (request) => deps.searchService.webSearch(request.user, request.body));
    app.post('/tools/catalog-search', {
      preHandler: app.authenticate,
      schema: {
        tags: ['tools'],
        summary: 'Search trusted GIS data catalogs for managed agent layer discovery',
        security: [{ bearerAuth: [] }],
        body: CatalogSearchBody,
        response: { 200: CatalogSearchResponse, ...errorResponses },
      },
    }, async (request) => deps.searchService.catalogSearch(request.user, request.body));
  };
}
