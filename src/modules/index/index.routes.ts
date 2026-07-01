import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { IndexService } from './index.service.js';
import {
  ChunkBody,
  ChunkResponse,
  ContextBody,
  EmbeddingsBody,
  EmbeddingsResponse,
  IndexStatusResponse,
  SearchBody,
  SearchResponse,
  WorkspaceParam,
} from './index.schema.js';

export function createIndexRoutes(deps: { indexService: IndexService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/embeddings', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], body: EmbeddingsBody, response: { 200: EmbeddingsResponse, ...errorResponses } },
    }, async (request) => deps.indexService.embed(request.user, request.body.texts));
    app.post('/index/:ws/chunks', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: ChunkBody, response: { 200: ChunkResponse, ...errorResponses } },
    }, async (request) => deps.indexService.enqueueChunks(request.user, request.params.ws, request.body.chunks));
    app.post('/index/:ws/context', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: ContextBody, response: { 200: ChunkResponse, ...errorResponses } },
    }, async (request) => deps.indexService.ingestContext(request.user, request.params.ws, request.body));
    app.post('/index/:ws/search', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: SearchBody, response: { 200: SearchResponse, ...errorResponses } },
    }, async (request) => deps.indexService.search(request.user, request.params.ws, request.body.query, request.body.limit));
    app.get('/index/:ws/status', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, response: { 200: IndexStatusResponse, ...errorResponses } },
    }, async (request) => deps.indexService.status(request.user, request.params.ws));
  };
}
