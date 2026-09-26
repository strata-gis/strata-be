import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { DataJobCancellation } from '../datahub/datahub.cancel.js';
import { DataJobCancelResponse } from '../datahub/datahub.schema.js';
import type { TreesService } from './trees.service.js';
import { TreesDetectBody, TreesDetectResponse, TreesIdParams, TreesJobResponse } from './trees.schema.js';

export function createTreesRoutes(deps: { treesService: TreesService; jobCancellation: DataJobCancellation }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post('/detect', {
      preHandler: app.authenticate,
      schema: {
        tags: ['trees'],
        summary: 'Queue a public-tree detection job for an Italian bbox',
        security: [{ bearerAuth: [] }],
        body: TreesDetectBody,
        response: { 202: TreesDetectResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(202).send(await deps.treesService.requestDetect(request.user, request.body)));

    app.get('/jobs/:id', {
      preHandler: app.authenticate,
      schema: {
        tags: ['trees'],
        summary: 'Poll an owned public-tree detection job',
        security: [{ bearerAuth: [] }],
        params: TreesIdParams,
        response: { 200: TreesJobResponse, ...errorResponses },
      },
    }, (request) => deps.treesService.getJob(request.user, request.params.id));

    app.post('/jobs/:id/cancel', {
      preHandler: app.authenticate,
      schema: {
        tags: ['trees'],
        summary: 'Cancel an owned public-tree detection job still queued or running, releasing its credit hold',
        security: [{ bearerAuth: [] }],
        params: TreesIdParams,
        response: { 200: DataJobCancelResponse, ...errorResponses },
      },
    }, (request) => deps.jobCancellation.cancel(request.user, request.params.id, 'trees'));
  };
}
