import { DiscoveryReviewBody, DiscoveryReviewResponse } from './discovery.review-schema.js';
import { DiscoveryPlanBody, DiscoveryPlanResponse, DiscoverySelectedRunBody, DiscoverySelectedRunResponse, DiscoveryCancelResponse } from './discovery.preview-schema.js';
import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { DiscoveryService } from './discovery.service.js';
import {
  DiscoveryIdParams,
  DiscoveryJobResponse,
  DiscoveryResolveBody,
  DiscoveryResolveResponse,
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

    for (const [path, kind] of [['plans', 'plan'], ['runs', 'run']] as const) {
      app.post(`/discovery/${path}/:id/cancel`, { preHandler: app.authenticate, schema: { tags: ['discovery'],
        summary: 'Cancel an owned discovery resource idempotently', security: [{ bearerAuth: [] }],
        params: DiscoveryIdParams, response: { 200: DiscoveryCancelResponse, ...errorResponses } } },
      (request) => deps.discoveryService.cancel(request.user, kind, request.params.id));
    }

    for (const kind of ['plans', 'runs'] as const) {
      app.post(`/discovery/${kind}/:id/reviews`, { preHandler: app.authenticate, schema: { tags: ['discovery'],
        summary: 'Record a versioned human correction or desktop import outcome', security: [{ bearerAuth: [] }],
        params: DiscoveryIdParams, body: DiscoveryReviewBody, response: { 201: DiscoveryReviewResponse, ...errorResponses } } },
      async (request, reply) => reply.code(201).send(await deps.discoveryService.review(request.user, kind, request.params.id, request.body, request.headers['idempotency-key'])));
    }

    app.post('/discovery/plans', { preHandler: app.authenticate, schema: { tags: ['discovery'],
      summary: 'Start a bounded discovery search and preview', security: [{ bearerAuth: [] }],
      body: DiscoveryPlanBody, response: { 202: DiscoveryPlanResponse, ...errorResponses } } },
    async (request, reply) => reply.code(202).send(await deps.discoveryService.requestPlan(request.user, request.body, request.headers['idempotency-key'])));

    app.get('/discovery/plans/:id', { preHandler: app.authenticate, schema: { tags: ['discovery'],
      summary: 'Read an owned discovery preview', security: [{ bearerAuth: [] }],
      params: DiscoveryIdParams, response: { 200: DiscoveryPlanResponse, ...errorResponses } } },
    (request) => deps.discoveryService.getPlan(request.user, request.params.id));

    app.post('/discovery/runs', {
      preHandler: app.authenticate,
      schema: {
        tags: ['discovery'],
        summary: 'Queue a trusted source-discovery kit as a ZIP artifact',
        security: [{ bearerAuth: [] }],
        body: DiscoverySelectedRunBody,
        response: { 202: DiscoverySelectedRunResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(202).send(await deps.discoveryService.requestRun(request.user, request.body, request.headers['idempotency-key'])));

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
