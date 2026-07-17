import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { AgentsService } from './agents.service.js';
import {
  AgentPolicyResponse,
  AgentRunBody,
  AgentRunParam,
  AgentRunResponse,
  AgentSessionBody,
  AgentSessionResponse,
  AgentsResponse,
  AuditBody,
  AuditResponse,
} from './agents.schema.js';

export function createAgentsRoutes(deps: { agentsService: AgentsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.get('/agents', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], response: { 200: AgentsResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.list(request.user));
    app.get('/agents/policy', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], response: { 200: AgentPolicyResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.policy(request.user));
    app.post('/agents/runs', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], body: AgentRunBody, response: { 200: AgentRunResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.createRun(request.user, request.body));
    app.post('/agents/runs/:id/approve', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], params: AgentRunParam, body: AgentSessionBody, response: { 200: AgentRunResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.approveRun(request.user, request.params.id, request.body.clientSessionId));
    app.post('/agents/runs/:id/complete', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], params: AgentRunParam, body: AgentSessionBody, response: { 200: AgentRunResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.completeRun(request.user, request.params.id, request.body.clientSessionId));
    app.post('/agents/sessions/heartbeat', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], body: AgentSessionBody, response: { 200: AgentSessionResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.heartbeatSession(request.user, request.body.clientSessionId));
    app.post('/agents/sessions/close', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], body: AgentSessionBody, response: { 204: { type: 'null' }, ...errorResponses } },
    }, async (request, reply) => {
      await deps.agentsService.closeSession(request.user, request.body.clientSessionId);
      return reply.code(204).send(null);
    });
    app.post('/audit', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], body: AuditBody, response: { 200: AuditResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.audit(request.user, request.body));
  };
}
