import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { ProjectsService } from './projects.service.js';
import {
  CompleteVersionResponse,
  CreateProjectBody,
  CreateVersionBody,
  CreateVersionResponse,
  DeleteProjectResponse,
  DownloadResponse,
  ProjectParams,
  ProjectResponse,
  ProjectVersionParams,
  ProjectsResponse,
  VersionsResponse,
} from './projects.schema.js';

const tags = ['projects'];
const security = [{ bearerAuth: [] }];

export function createProjectsRoutes(deps: { projectsService: ProjectsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const { projectsService } = deps;

    app.post('/projects', {
      preHandler: app.authenticate,
      schema: { tags, security, body: CreateProjectBody, response: { 200: ProjectResponse, ...errorResponses } },
    }, async (request) => projectsService.create(request.user, request.body));

    app.get('/projects', {
      preHandler: app.authenticate,
      schema: { tags, security, response: { 200: ProjectsResponse, ...errorResponses } },
    }, async (request) => projectsService.list(request.user));

    app.get('/projects/:id', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectParams, response: { 200: ProjectResponse, ...errorResponses } },
    }, async (request) => projectsService.get(request.user, request.params.id));

    app.delete('/projects/:id', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectParams, response: { 200: DeleteProjectResponse, ...errorResponses } },
    }, async (request) => projectsService.remove(request.user, request.params.id));

    // Save handshake: begin a version → presigned PUT → complete once the bytes are uploaded.
    app.post('/projects/:id/versions', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectParams, body: CreateVersionBody, response: { 200: CreateVersionResponse, ...errorResponses } },
    }, async (request) => projectsService.createVersion(request.user, request.params.id, request.body));

    app.post('/projects/:id/versions/:versionId/complete', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectVersionParams, response: { 200: CompleteVersionResponse, ...errorResponses } },
    }, async (request) => projectsService.completeVersion(request.user, request.params.id, request.params.versionId));

    app.get('/projects/:id/versions', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectParams, response: { 200: VersionsResponse, ...errorResponses } },
    }, async (request) => projectsService.listVersions(request.user, request.params.id));

    // Restore / pull-to-new-device: presigned GET for the current or a historical version.
    app.get('/projects/:id/download', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectParams, response: { 200: DownloadResponse, ...errorResponses } },
    }, async (request) => projectsService.downloadCurrent(request.user, request.params.id));

    app.get('/projects/:id/versions/:versionId/download', {
      preHandler: app.authenticate,
      schema: { tags, security, params: ProjectVersionParams, response: { 200: DownloadResponse, ...errorResponses } },
    }, async (request) => projectsService.downloadVersion(request.user, request.params.id, request.params.versionId));
  };
}
