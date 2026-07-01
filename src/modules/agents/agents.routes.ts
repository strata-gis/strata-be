import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { AgentsService } from './agents.service.js';
import {
  AgentPolicyResponse,
  AgentRunBody,
  AgentRunParam,
  AgentRunResponse,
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
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], params: AgentRunParam, response: { 200: AgentRunResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.approveRun(request.user, request.params.id));
    app.post('/audit', {
      preHandler: app.authenticate,
      schema: { tags: ['agents'], security: [{ bearerAuth: [] }], body: AuditBody, response: { 200: AuditResponse, ...errorResponses } },
    }, async (request) => deps.agentsService.audit(request.user, request.body));
  };
}
