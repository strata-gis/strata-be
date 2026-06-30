import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { WorkspacesService } from './workspaces.service.js';
import {
  SessionsBody,
  SessionsResponse,
  WorkspaceBody,
  WorkspaceParams,
  WorkspacePatchBody,
  WorkspaceResponse,
  WorkspacesResponse,
} from './workspaces.schema.js';

export function createWorkspacesRoutes(deps: { workspacesService: WorkspacesService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post('/workspaces', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], body: WorkspaceBody, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.upsert(request.user.id, request.body));
    app.get('/workspaces', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], response: { 200: WorkspacesResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.list(request.user.id));
    app.get('/workspaces/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.get(request.user.id, request.params.id));
    app.patch('/workspaces/:id', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, body: WorkspacePatchBody, response: { 200: WorkspaceResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.patch(request.user.id, request.params.id, request.body));
    app.put('/workspaces/:id/sessions', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, body: SessionsBody, response: { 200: SessionsResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.putSessions(request.user.id, request.params.id, request.body.sessions));
    app.get('/workspaces/:id/sessions', {
      preHandler: app.authenticate,
      schema: { tags: ['workspaces'], security: [{ bearerAuth: [] }], params: WorkspaceParams, response: { 200: SessionsResponse, ...errorResponses } },
    }, async (request) => deps.workspacesService.listSessions(request.user.id, request.params.id));
  };
}
