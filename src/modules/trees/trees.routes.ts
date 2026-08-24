import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { TreesService } from './trees.service.js';
import { TreesDetectBody, TreesDetectResponse, TreesIdParams } from './trees.schema.js';
import { DataHubJobResponse } from '../datahub/datahub.schema.js';

export function createTreesRoutes(deps: { treesService: TreesService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post('/detect', {
      preHandler: app.authenticate,
      schema: {
        tags: ['trees'],
        summary: 'Queue a Lombardy public-tree detection job',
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
        response: { 200: DataHubJobResponse, ...errorResponses },
      },
    }, (request) => deps.treesService.getJob(request.user, request.params.id));
  };
}
