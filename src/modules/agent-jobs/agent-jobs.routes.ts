import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { AgentJobsQueries } from './agent-jobs.queries.js';
import {
  AgentJobApproveBody, AgentJobEventsQuery, AgentJobIdParams, AgentJobListQuery, AgentJobQuoteBody, CreateAgentJobBody,
} from './agent-jobs.schema.js';
import type { AgentJobsService } from './agent-jobs.service.js';
import {
  AgentDefinitionsResponse, AgentJobEventsResponse, AgentJobListResponse, AgentJobQuoteResponse, AgentJobResultView, AgentJobReviewsResponse, AgentJobView,
  CreateAgentJobResponse,
} from './agent-jobs.view-schema.js';

export function createAgentJobsRoutes(deps: { service: AgentJobsService; queries: AgentJobsQueries }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const auth = { preHandler: app.authenticate };
    const base = { tags: ['agent-jobs'], security: [{ bearerAuth: [] }] };

    app.get('/agent-definitions', { ...auth, schema: { ...base, summary: 'List server-side agents available to the account',
      response: { 200: AgentDefinitionsResponse, ...errorResponses } } },
    (request) => deps.queries.definitions(request.user));

    app.post('/agent-jobs/quote', { ...auth, schema: { ...base, summary: 'Quote the maximum credits an agent job can spend',
      body: AgentJobQuoteBody, response: { 200: AgentJobQuoteResponse, ...errorResponses } } },
    (request) => deps.service.quote(request.user, request.body));

    app.post('/agent-jobs', { ...auth, schema: { ...base, summary: 'Start an agent job (Idempotency-Key required)',
      body: CreateAgentJobBody, response: { 202: CreateAgentJobResponse, ...errorResponses } } },
    async (request, reply) => reply.code(202).send(
      await deps.service.create(request.user, request.body, request.headers['idempotency-key'], 'rest')));

    app.get('/agent-jobs', { ...auth, schema: { ...base, summary: 'List the account agent jobs',
      querystring: AgentJobListQuery, response: { 200: AgentJobListResponse, ...errorResponses } } },
    (request) => deps.queries.list(request.user, request.query));

    app.get('/agent-jobs/:id', { ...auth, schema: { ...base, summary: 'Read an agent job',
      params: AgentJobIdParams, response: { 200: AgentJobView, ...errorResponses } } },
    (request) => deps.queries.get(request.user, request.params.id));

    app.get('/agent-jobs/:id/events', { ...auth, config: { rateLimit: false }, schema: { ...base,
      summary: 'Read job events after a sequence number, waiting up to 12 s for new ones',
      params: AgentJobIdParams, querystring: AgentJobEventsQuery, response: { 200: AgentJobEventsResponse, ...errorResponses } } },
    (request) => deps.queries.events(request.user, request.params.id, request.query.after_seq ?? 0,
      request.query.wait_seconds ?? 0, request.query.limit ?? 50));

    app.get('/agent-jobs/:id/result', { ...auth, schema: { ...base, summary: 'Read the result and signed artifact links of a finished job',
      params: AgentJobIdParams, response: { 200: AgentJobResultView, ...errorResponses } } },
    (request) => deps.queries.result(request.user, request.params.id));

    app.get('/agent-jobs/:id/reviews', { ...auth, schema: { ...base, summary: 'Read the human review history for an agent job',
      params: AgentJobIdParams, response: { 200: AgentJobReviewsResponse, ...errorResponses } } },
    (request) => deps.queries.reviews(request.user, request.params.id));

    app.post('/agent-jobs/:id/cancel', { ...auth, schema: { ...base, summary: 'Cancel an agent job idempotently',
      params: AgentJobIdParams, response: { 200: AgentJobView, ...errorResponses } } },
    (request) => deps.service.cancel(request.user, request.params.id));

    app.post('/agent-jobs/:id/approve', { ...auth, schema: { ...base, summary: 'Approve or reject the gate an agent job is waiting on',
      params: AgentJobIdParams, body: AgentJobApproveBody, response: { 200: AgentJobView, ...errorResponses } } },
    (request) => deps.service.approve(request.user, request.params.id, request.body, 'rest'));
  };
}
