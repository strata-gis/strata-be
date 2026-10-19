import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { DataJobCancellation } from './datahub.cancel.js';
import type { DataHubService } from './datahub.service.js';
import {
  DataHubArtifactsQuery,
  DataHubArtifactsResponse,
  DataHubDownloadQuery,
  DataHubExtractBody,
  DataHubExtractResponse,
  DataHubIdParams,
  DataHubJobResponse,
  DataHubSearchBody,
  DataHubSearchResponse,
  DataHubSourcesResponse,
  DataJobCancelResponse,
} from './datahub.schema.js';

export function createDataHubRoutes(deps: { dataHubService: DataHubService; jobCancellation: DataJobCancellation }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get('/sources', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'List enabled curated Data Hub sources',
        security: [{ bearerAuth: [] }],
        response: { 200: DataHubSourcesResponse, ...errorResponses },
      },
    }, () => deps.dataHubService.listSources());

    app.post('/search', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'Search the curated registry before web fallback',
        security: [{ bearerAuth: [] }],
        body: DataHubSearchBody,
        response: { 200: DataHubSearchResponse, ...errorResponses },
      },
    }, (request) => deps.dataHubService.search(request.user, request.body));

    app.post('/extract', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'Queue a WFS GeoJSON or HTTP zip extraction',
        security: [{ bearerAuth: [] }],
        body: DataHubExtractBody,
        response: { 202: DataHubExtractResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(202).send(await deps.dataHubService.requestExtract(request.user, request.body)));

    app.get('/jobs/:id', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'Poll an owned Data Hub job',
        security: [{ bearerAuth: [] }],
        params: DataHubIdParams,
        response: { 200: DataHubJobResponse, ...errorResponses },
      },
    }, (request) => deps.dataHubService.getJob(request.user, request.params.id));

    app.post('/jobs/:id/cancel', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'Cancel an owned Data Hub job still queued or running, releasing its credit hold',
        security: [{ bearerAuth: [] }],
        params: DataHubIdParams,
        response: { 200: DataJobCancelResponse, ...errorResponses },
      },
    }, (request) => deps.jobCancellation.cancel(request.user, request.params.id, 'datahub'));

    app.get('/artifacts', {
      preHandler: app.authenticate,
      schema: {
        tags: ['datahub'],
        summary: 'List owned Data Hub artifacts',
        security: [{ bearerAuth: [] }],
        querystring: DataHubArtifactsQuery,
        response: { 200: DataHubArtifactsResponse, ...errorResponses },
      },
    }, (request) => deps.dataHubService.listArtifacts(request.user, request.query.limit));

    app.get('/artifacts/download', {
      config: { rateLimit: false },
      schema: {
        tags: ['datahub'],
        summary: 'Download an artifact through a short-lived local-test signed URL',
        querystring: DataHubDownloadQuery,
      },
    }, async (request, reply) => {
      const artifact = await deps.dataHubService.download(
        request.query.path,
        request.query.expires,
        request.query.token,
      );
      // Served from the API origin: never let a browser sniff or run it as a page.
      reply.header('x-content-type-options', 'nosniff');
      reply.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      if (artifact.fileName) {
        reply.header('content-disposition', `attachment; filename="${artifact.fileName.replace(/[^\w.-]/gu, '_')}"`);
      }
      return reply.type(artifact.contentType).send(artifact.content);
    });
  };
}
