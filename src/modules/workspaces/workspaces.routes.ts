import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { WorkspacesService } from './workspaces.service.js';
import {
  SessionsBody,
  SessionsResponse,
  WorkspaceMemberBody,
  WorkspaceMemberParams,
  WorkspaceMembersResponse,
  WorkspaceRemoveMemberResponse,
  WorkspaceBody,
  WorkspaceParams,
  WorkspacePatchBody,
  WorkspaceResponse,
  WorkspaceDeleteResponse,
  WorkspacesResponse,
} from './workspaces.schema.js';

export function createWorkspacesRoutes(deps: { workspacesService: WorkspacesService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/workspaces', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], body: WorkspaceBody, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.upsert(request.user, request.body));
    app.get('/workspaces', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], response: { 200: WorkspacesResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.list(request.user));
    app.get('/workspaces/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.get(request.user, request.params.id));
    app.patch('/workspaces/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, body: WorkspacePatchBody, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.patch(request.user, request.params.id, request.body));
    app.delete('/workspaces/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 202: WorkspaceDeleteResponse, ...errorResponses } },
    }, async (request, reply) => reply.code(202).send(await deps.workspacesService.delete(request.user, request.params.id)));
    app.get('/workspaces/:id/members', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 200: WorkspaceMembersResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.listMembers(request.user, request.params.id));
    app.post('/workspaces/:id/members', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, body: WorkspaceMemberBody, response: { 200: WorkspaceMembersResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.addMember(request.user, request.params.id, request.body));
    app.delete('/workspaces/:id/members/:memberId', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceMemberParams, response: { 200: WorkspaceRemoveMemberResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.removeMember(request.user, request.params.id, request.params.memberId));
    app.put('/workspaces/:id/sessions', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, body: SessionsBody, response: { 200: SessionsResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.putSessions(request.user, request.params.id, request.body.sessions));
    app.get('/workspaces/:id/sessions', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 200: SessionsResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.listSessions(request.user, request.params.id));
  };
}
