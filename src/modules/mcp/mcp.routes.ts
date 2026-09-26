import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { McpService } from './mcp.service.js';
import {
  McpCallBody,
  McpCallResponse,
  McpServerSlugParams,
  McpServerSummary,
  McpServersResponse,
  McpServerToggleBody,
} from './mcp.schema.js';

export function createMcpRoutes(deps: { mcpService: McpService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.get('/mcp/servers', {
      preHandler: app.authenticate,
      schema: {
        tags: ['mcp'],
        summary: 'List curated MCP connectors available to the signed-in user',
        security: [{ bearerAuth: [] }],
        response: { 200: McpServersResponse, ...errorResponses },
      },
    }, async (request) => deps.mcpService.listServers(request.user));

    app.patch('/mcp/servers/:slug', {
      preHandler: app.authenticate,
      schema: {
        tags: ['mcp'],
        summary: 'Enable or disable a curated MCP connector for the current user',
        security: [{ bearerAuth: [] }],
        params: McpServerSlugParams,
        body: McpServerToggleBody,
        response: { 200: McpServerSummary, ...errorResponses },
      },
    }, async (request) => deps.mcpService.setServerEnabled(request.user, request.params.slug, request.body.enabled));

    app.post('/tools/mcp-call', {
      preHandler: app.authenticate,
      schema: {
        tags: ['tools'],
        summary: 'Execute a namespaced MCP tool through the managed gateway',
        security: [{ bearerAuth: [] }],
        body: McpCallBody,
        response: { 200: McpCallResponse, ...errorResponses },
      },
    }, async (request) => {
      const header = request.headers['idempotency-key'];
      const idempotencyKey = request.body.idempotencyKey ?? (Array.isArray(header) ? header[0] : header);
      return deps.mcpService.call(request.user, { ...request.body, idempotencyKey });
    });
  };
}
