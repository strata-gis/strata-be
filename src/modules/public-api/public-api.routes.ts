import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { PublicApiService } from './public-api.service.js';
import { ApiKeyBody, ApiKeyResponse, ApiKeysResponse, RunBody, RunParams, RunResponse } from './public-api.schema.js';

export function createPublicApiRoutes(deps: { publicApiService: PublicApiService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/api-keys', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], body: ApiKeyBody, response: { 200: ApiKeyResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.createKey(request.user.id, request.body));
    app.get('/api-keys', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], response: { 200: ApiKeysResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.listKeys(request.user.id));
    app.post('/gis-runs', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], body: RunBody, response: { 200: RunResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.createRun(request.user.id, request.body));
    app.get('/gis-runs/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], params: RunParams, response: { 200: RunResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.getRun(request.user.id, request.params.id));
  };
}
