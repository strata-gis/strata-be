import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { EnterpriseService } from './enterprise.service.js';
import {
  OrgAuditExportResponse,
  OrgBody,
  OrgCreditsBody,
  OrgMemberBody,
  OrgMemberParams,
  OrgMembersResponse,
  OrgParams,
  OrgPolicyBody,
  OrgRemoveMemberResponse,
  OrgResponse,
  OrgSeatsBody,
  OrgSsoBody,
  OrgsResponse,
} from './enterprise.schema.js';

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
    app.get('/orgs/:id/members', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, response: { 200: OrgMembersResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.listMembers(request.user.id, request.params.id));
    app.post('/orgs/:id/members', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, body: OrgMemberBody, response: { 200: OrgMembersResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.addMember(request.user.id, request.params.id, request.body));
    app.delete('/orgs/:id/members/:memberId', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgMemberParams, response: { 200: OrgRemoveMemberResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.removeMember(request.user.id, request.params.id, request.params.memberId));
    app.patch('/orgs/:id/seats', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, body: OrgSeatsBody, response: { 200: OrgResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.updateSeats(request.user.id, request.params.id, request.body.seatsLimit));
    app.patch('/orgs/:id/pooled-credits', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, body: OrgCreditsBody, response: { 200: OrgResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.updatePooledCredits(request.user.id, request.params.id, request.body.pooledCredits));
    app.patch('/orgs/:id/sso', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, body: OrgSsoBody, response: { 200: OrgResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.configureSso(request.user.id, request.params.id, request.body));
    app.get('/orgs/:id/audit-export', {
      preHandler: app.authenticate,
      schema: { tags: ['enterprise'], security: [{ bearerAuth: [] }], params: OrgParams, response: { 200: OrgAuditExportResponse, ...errorResponses } },
    }, async (request) => deps.enterpriseService.auditExport(request.user.id, request.params.id));
  };
}
