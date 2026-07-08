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

function contentText(content: string | unknown[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const record = block as Record<string, unknown>;
      if (typeof record.text === 'string') return record.text;
      if (typeof record.content === 'string') return record.content;
      return '';
    })
    .join('');
}

function estimateInput(messages: Array<{ content: string | unknown[] }>, system?: string): number {
  return messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), system ? estimateTokens(system) : 0);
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
          if (prepared.raw) return prepared.raw;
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
          let rawStream = false;
          // Collected so the settled completion carries tool calls and stop reason:
          // chat persistence would otherwise see none of them on the SSE path.
          const toolUseBlocks: unknown[] = [];
          let stopReason: string | undefined;
          for await (const event of prepared.stream) {
            provider = event.provider;
            upstreamModel = event.model;
            if (event.raw) {
              rawStream = true;
              const raw = event.raw as Record<string, unknown>;
              const block = raw.content_block as Record<string, unknown> | undefined;
              if (raw.type === 'content_block_start' && block?.type === 'tool_use') toolUseBlocks.push(block);
              const delta = raw.delta as Record<string, unknown> | undefined;
              if (raw.type === 'message_delta' && typeof delta?.stop_reason === 'string') stopReason = delta.stop_reason;
              reply.raw.write(sseData(event.raw));
            }
            if (event.text) {
              text += event.text;
              if (!event.raw) {
                reply.raw.write(sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: event.text } }));
              }
            }
            if (event.usage) {
              usage = {
                input_tokens: event.usage.input_tokens || usage?.input_tokens || 0,
                output_tokens: event.usage.output_tokens || usage?.output_tokens || 0,
              };
            }
          }
          const finalUsage = usage ?? { input_tokens: estimateInput(request.body.messages, request.body.system), output_tokens: estimateTokens(text) };
          if (!rawStream) reply.raw.write(sseData({ type: 'message_delta', usage: finalUsage }));
          await prepared.settle({
            text,
            provider,
            model: upstreamModel,
            usage: finalUsage,
            raw: toolUseBlocks.length > 0 || stopReason ? { content: toolUseBlocks, stop_reason: stopReason } : undefined,
          });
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
