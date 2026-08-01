import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { IndexService } from './index.service.js';
import {
  ChatPromoteBody,
  ChunkBody,
  ContextBody,
  EmbeddingsBody,
  EmbeddingsResponse,
  FileAcceptedResponse,
  FileIngestBody,
  FileParam,
  FilesResponse,
  IndexStatusResponse,
  LegacyIngestResponse,
  PurgeAcceptedResponse,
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
    app.get('/index/:ws/files', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, response: { 200: FilesResponse, ...errorResponses } },
    }, async (request) => deps.indexService.listFiles(request.user, request.params.ws));
    app.post('/index/:ws/files', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: FileIngestBody, response: { 202: FileAcceptedResponse, ...errorResponses } },
    }, async (request, reply) => reply.code(202).send(await deps.indexService.ingestFile(request.user, request.params.ws, request.body)));
    app.post('/index/:ws/files/from-chat', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: ChatPromoteBody, response: { 202: FileAcceptedResponse, ...errorResponses } },
    }, async (request, reply) => reply.code(202).send(await deps.indexService.ingestFile(request.user, request.params.ws, request.body, 'chat_promote')));
    app.delete('/index/:ws/files/:fileId', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: FileParam, response: { 202: PurgeAcceptedResponse, ...errorResponses } },
    }, async (request, reply) => reply.code(202).send(await deps.indexService.deleteFile(request.user, request.params.ws, request.params.fileId)));
    app.post('/index/:ws/chunks', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: ChunkBody, response: { 200: LegacyIngestResponse, ...errorResponses } },
    }, async (request) => deps.indexService.enqueueChunks(request.user, request.params.ws, request.body));
    app.post('/index/:ws/context', {
      preHandler: app.authenticate,
      schema: { tags: ['index'], security: [{ bearerAuth: [] }], params: WorkspaceParam, body: ContextBody, response: { 200: LegacyIngestResponse, ...errorResponses } },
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
