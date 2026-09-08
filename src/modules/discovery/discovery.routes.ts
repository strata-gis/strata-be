import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { DiscoveryService } from './discovery.service.js';
import {
  DiscoveryIdParams,
  DiscoveryJobResponse,
  DiscoveryResolveBody,
  DiscoveryResolveResponse,
  DiscoveryRunBody,
  DiscoveryRunResponse,
} from './discovery.schema.js';

export function createDiscoveryRoutes(deps: { discoveryService: DiscoveryService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post('/tools/discovery-resolve', {
      preHandler: app.authenticate,
      schema: {
        tags: ['tools'],
        summary: 'Resolve a natural-language GIS source-discovery intent',
        security: [{ bearerAuth: [] }],
        body: DiscoveryResolveBody,
        response: { 200: DiscoveryResolveResponse, ...errorResponses },
      },
    }, (request) => deps.discoveryService.resolve(request.user, request.body));

    app.post('/discovery/runs', {
      preHandler: app.authenticate,
      schema: {
        tags: ['discovery'],
        summary: 'Queue a trusted source-discovery kit as a ZIP artifact',
        security: [{ bearerAuth: [] }],
        body: DiscoveryRunBody,
        response: { 202: DiscoveryRunResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(202).send(await deps.discoveryService.requestRun(request.user, request.body)));

    app.get('/discovery/runs/:id', {
      preHandler: app.authenticate,
      schema: {
        tags: ['discovery'],
        summary: 'Poll an owned discovery run',
        security: [{ bearerAuth: [] }],
        params: DiscoveryIdParams,
        response: { 200: DiscoveryJobResponse, ...errorResponses },
      },
    }, (request) => deps.discoveryService.getRun(request.user, request.params.id));
  };
}
