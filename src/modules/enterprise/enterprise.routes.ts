import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { EnterpriseService } from './enterprise.service.js';
import { OrgBody, OrgParams, OrgPolicyBody, OrgResponse, OrgsResponse } from './enterprise.schema.js';

export function createEnterpriseRoutes(deps: { enterpriseService: EnterpriseService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/orgs', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], body: OrgBody, response: { 200: OrgResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.create(request.user.id, request.body));
    app.get('/orgs', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], response: { 200: OrgsResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.list(request.user.id));
    app.patch('/orgs/:id/policy', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, body: OrgPolicyBody, response: { 200: OrgResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.updatePolicy(request.user.id, request.params.id, request.body.policy));
  };
}
