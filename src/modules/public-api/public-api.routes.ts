import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { PublicApiService } from './public-api.service.js';
import {
  ApiKeyBody,
  ApiKeyParams,
  ApiKeyResponse,
  ApiKeyRevokeResponse,
  ApiKeysResponse,
  RunBody,
  RunParams,
  RunResponse,
} from './public-api.schema.js';

function bearerToken(request: { headers: { authorization?: string } }): string | null {
  const header = request.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
}

export function createPublicApiRoutes(deps: { publicApiService: PublicApiService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const authOrApiKey = (scopes: string[]) => async (request: Parameters<typeof app.authenticate>[0], reply: Parameters<typeof app.authenticate>[1]) => {
      try {
        await app.authenticate(request, reply);
      } catch {
        request.user = await deps.publicApiService.authenticateKey(bearerToken(request), scopes);
      }
    };

    app.post('/api-keys', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], body: ApiKeyBody, response: { 200: ApiKeyResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.createKey(request.user.id, request.body));
    app.get('/api-keys', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], response: { 200: ApiKeysResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.listKeys(request.user.id));
    app.delete('/api-keys/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], params: ApiKeyParams, response: { 200: ApiKeyRevokeResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.revokeKey(request.user.id, request.params.id));
    app.post('/gis-runs', {
      preHandler: authOrApiKey(['gis:run']),
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], body: RunBody, response: { 200: RunResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.createRun(request.user, request.body, request.headers['idempotency-key']));
    app.get('/gis-runs/:id', {
      preHandler: authOrApiKey(['gis:read', 'gis:run']),
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], params: RunParams, response: { 200: RunResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.getRun(request.user, request.params.id));
    app.post('/gis-runs/:id/approve', {
      preHandler: authOrApiKey(['gis:run']),
      schema: { tags: ['public-api'], security: [{ bearerAuth: [] }], params: RunParams, response: { 200: RunResponse, ...errorResponses } },
    }, async (request) => deps.publicApiService.approveRun(request.user, request.params.id));
  };
}
