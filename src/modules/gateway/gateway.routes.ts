import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { ProviderCompletion } from './gateway.providers.js';
import type { GatewayService } from './gateway.service.js';
import { GatewayBody, GatewayResponse } from './gateway.schema.js';

function sseData(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimateInput(messages: Array<{ content: string }>): number {
  return messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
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
        if (!request.body.stream) {
          const prepared = await deps.gatewayService.prepare(request.user, request.body);
          await prepared.settle();
          return {
            type: 'message' as const,
            content: prepared.text,
            usage: prepared.usage,
          };
        }

        const prepared = await deps.gatewayService.prepareStream(request.user, request.body);
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        try {
          let text = '';
          let provider = 'local';
          let upstreamModel = request.body.model;
          let usage: ProviderCompletion['usage'] | undefined;
          for await (const event of prepared.stream) {
            provider = event.provider;
            upstreamModel = event.model;
            if (event.text) {
              text += event.text;
              reply.raw.write(sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: event.text } }));
            }
            if (event.usage) usage = event.usage;
          }
          const finalUsage = usage ?? { input_tokens: estimateInput(request.body.messages), output_tokens: estimateTokens(text) };
          reply.raw.write(sseData({ type: 'message_delta', usage: finalUsage }));
          await prepared.settle({ text, provider, model: upstreamModel, usage: finalUsage });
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
