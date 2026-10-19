import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { DrawingsService } from './drawings.service.js';
import {
  DrawingCompleteResponse,
  DrawingCreateBody,
  DrawingCreateResponse,
  DrawingIdParams,
  DrawingListResponse,
  DrawingRow,
  DrawingParams,
  drawingErrorResponses,
} from './drawings.schema.js';

export function createDrawingsRoutes(deps: { drawingsService: DrawingsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post('/workspaces/:id/drawings', {
      preHandler: app.authenticate,
      schema: {
        tags: ['drawings'],
        summary: 'Reserve a PDF upload inside a workspace folder',
        security: [{ bearerAuth: [] }],
        params: DrawingParams,
        body: DrawingCreateBody,
        response: { 201: DrawingCreateResponse, ...drawingErrorResponses },
      },
    }, async (request, reply) => reply.code(201).send(
      await deps.drawingsService.create(request.user, request.params.id, request.body),
    ));

    app.get('/workspaces/:id/drawings/:drawingId', {
      preHandler: app.authenticate,
      schema: {
        tags: ['drawings'],
        summary: 'Read one converted sheet',
        security: [{ bearerAuth: [] }],
        params: DrawingIdParams,
        response: { 200: DrawingRow, ...drawingErrorResponses },
      },
    }, (request) => deps.drawingsService.get(request.user, request.params.id, request.params.drawingId));

    app.get('/workspaces/:id/drawings', {
      preHandler: app.authenticate,
      schema: {
        tags: ['drawings'],
        summary: 'List converted sheets in a workspace folder',
        security: [{ bearerAuth: [] }],
        params: DrawingParams,
        response: { 200: DrawingListResponse, ...drawingErrorResponses },
      },
    }, (request) => deps.drawingsService.list(request.user, request.params.id));

    app.post('/workspaces/:id/drawings/:drawingId/complete', {
      preHandler: app.authenticate,
      schema: {
        tags: ['drawings'],
        summary: 'Verify the uploaded PDF and queue conversion',
        security: [{ bearerAuth: [] }],
        params: DrawingIdParams,
        response: { 202: DrawingCompleteResponse, ...drawingErrorResponses },
      },
    }, async (request, reply) => reply.code(202).send(
      await deps.drawingsService.complete(request.user, request.params.id, request.params.drawingId),
    ));
  };
}
