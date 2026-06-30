import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { GatewayService } from './gateway.service.js';
import { GatewayBody, GatewayResponse } from './gateway.schema.js';

function sseData(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

export function createGatewayRoutes(deps: { gatewayService: GatewayService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post(
      '/ai/messages',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['gateway'],
          summary: 'Managed SimpleFormat chat endpoint for Strata Desktop',
          security: [{ bearerAuth: [] }],
          body: GatewayBody,
          response: { 200: GatewayResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const prepared = await deps.gatewayService.prepare(request.user, request.body);
        if (!request.body.stream) {
          await prepared.settle();
          return {
            type: 'message' as const,
            content: prepared.text,
            usage: prepared.usage,
          };
        }

        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        try {
          reply.raw.write(
            sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: prepared.text } }),
          );
          reply.raw.write(sseData({ type: 'message_delta', usage: prepared.usage }));
          await prepared.settle();
          reply.raw.end();
        } catch (error) {
          await prepared.release();
          reply.raw.destroy(error as Error);
        }
        return reply;
      },
    );
  };
}
