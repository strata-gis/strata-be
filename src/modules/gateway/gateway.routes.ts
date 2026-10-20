import { createAppError } from '../../core/errors.js';
import { providerErrorFields } from './gateway.provider-errors.js';
import {
  CLIENT_DISCONNECT_REASON,
  clientClosedWithoutOutput,
  SSE_HEARTBEAT_INTERVAL_MS,
  startSseHeartbeat,
  UPSTREAM_STREAM_TIMEOUT_MS,
  upstreamSignal,
} from './gateway.stream-lifetime.js';
import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { ProviderCompletion } from './gateway.providers.js';
import type { GatewayService } from './gateway.service.js';
import { GatewayBody, GatewayResponse } from './gateway.schema.js';

function sseData(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function sseErrorPayload(error: unknown, requestId: string, partial: boolean): { error: Record<string, unknown> } {
  const err = error as { message?: string; code?: string; status?: number; statusCode?: number; retryAfter?: number };
  const status = typeof err.status === 'number' ? err.status : typeof err.statusCode === 'number' ? err.statusCode : undefined;
  const message =
    typeof err.message === 'string' && err.message.trim().length > 0
      ? err.message
      : 'The managed model provider closed the stream without a completion.';
  const payload: Record<string, unknown> = { type: 'api_error', message, ...providerErrorFields(error, requestId),
    ...(partial ? { recoverable: false, partial_output: true } : {}) };
  if (typeof err.code === 'string') payload.error_code = err.code;
  if (status !== undefined) payload.code = status;
  if (typeof err.retryAfter === 'number' && Number.isFinite(err.retryAfter) && err.retryAfter >= 0) {
    payload.retry_after = err.retryAfter;
  }
  return { error: payload };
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

export function createGatewayRoutes(deps: {
  gatewayService: GatewayService;
  heartbeatIntervalMs?: number;
  upstreamTimeoutMs?: number;
}): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    app.post(
      '/ai/messages',
      {
        preHandler: app.authenticate,
        bodyLimit: 8 * 1024 * 1024,
        schema: {
          tags: ['gateway'],
          summary: 'Managed SimpleFormat chat endpoint for Strata Desktop',
          security: [{ bearerAuth: [] }],
          body: GatewayBody,
          response: { 200: GatewayResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const clientAbort = new AbortController();
        const signal = upstreamSignal(clientAbort.signal, deps.upstreamTimeoutMs ?? UPSTREAM_STREAM_TIMEOUT_MS);
        if (!request.body.stream) {
          const onAborted = () => clientAbort.abort(CLIENT_DISCONNECT_REASON);
          request.raw.on('aborted', onAborted);
          try {
            const prepared = await deps.gatewayService.prepare(request.user, request.body, { signal });
            await prepared.settle();
            if (prepared.raw) return prepared.raw;
            return {
              type: 'message' as const,
              content: prepared.text,
              usage: prepared.usage,
            };
          } finally {
            request.raw.off('aborted', onAborted);
          }
        }

        // The Strata agent closes the SSE stream the moment it has a tool call to run, so
        // client disconnects after output are the norm, not an error. A disconnect before any
        // token aborts the upstream fetch and releases the hold. Without these listeners the
        // socket 'error' is unhandled and crashes the whole Cloud Run instance.
        const state = { clientGone: false, produced: false };
        const onClientGone = () => {
          state.clientGone = true;
          if (!state.produced) clientAbort.abort(CLIENT_DISCONNECT_REASON);
        };
        request.raw.on('aborted', onClientGone);
        reply.raw.on('error', onClientGone);
        reply.raw.on('close', onClientGone);
        const prepared = await deps.gatewayService.prepareStream(request.user, request.body, signal);
        if (request.raw.aborted) onClientGone();
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
        });
        const heartbeat = startSseHeartbeat({
          intervalMs: deps.heartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS,
          shouldWrite: () => !state.clientGone && !reply.raw.writableEnded,
          write: (chunk) => {
            if (state.clientGone || reply.raw.writableEnded) return;
            reply.raw.write(chunk);
          },
        });
        const write = (value: unknown): void => {
          if (state.clientGone || reply.raw.writableEnded) return;
          heartbeat.touch();
          reply.raw.write(sseData(value));
        };
        let text = '';
        let provider = 'local';
        let upstreamModel = request.body.model;
        let usage: ProviderCompletion['usage'] | undefined;
        let rawStream = false;
        // Collected so the settled completion carries tool calls and stop reason:
        // chat persistence would otherwise see none of them on the SSE path.
        const toolUseBlocks: unknown[] = [];
        let stopReason: string | undefined;
        const finalUsage = (): ProviderCompletion['usage'] =>
          usage ?? { input_tokens: estimateInput(request.body.messages, request.body.system), output_tokens: estimateTokens(text) };
        const producedOutput = () => Boolean(text || toolUseBlocks.length > 0 || usage);
        try {
          for await (const event of prepared.stream) {
            provider = event.provider;
            upstreamModel = event.model;
            if (event.text || event.raw || event.usage) state.produced = true;
            if (event.raw) {
              rawStream = true;
              const raw = event.raw as Record<string, unknown>;
              const block = raw.content_block as Record<string, unknown> | undefined;
              if (raw.type === 'content_block_start' && block?.type === 'tool_use') toolUseBlocks.push(block);
              const delta = raw.delta as Record<string, unknown> | undefined;
              if (raw.type === 'message_delta' && typeof delta?.stop_reason === 'string') stopReason = delta.stop_reason;
              write(event.raw);
            }
            if (event.text) {
              text += event.text;
              if (!event.raw) write({ type: 'content_block_delta', delta: { type: 'text_delta', text: event.text } });
            }
            if (event.usage) {
              usage = {
                ...usage, ...event.usage,
                input_tokens: event.usage.input_tokens || usage?.input_tokens || 0,
                output_tokens: event.usage.output_tokens || usage?.output_tokens || 0,
              };
            }
            if (state.clientGone) break;
          }
          const completion = {
            text,
            provider,
            model: upstreamModel,
            usage: finalUsage(),
            raw: toolUseBlocks.length > 0 || stopReason ? { content: toolUseBlocks, stop_reason: stopReason } : undefined,
          };
          if (clientClosedWithoutOutput(state.clientGone, producedOutput())) {
            await prepared.fail(createAppError({
              code: 'client_disconnected',
              statusCode: 499,
              message: 'The client closed the stream before the model produced a response.',
            }));
          } else {
            if (!rawStream) write({ type: 'message_delta', usage: finalUsage() });
            // Settle when the upstream produced tokens, including after a tool-call disconnect:
            // the provider already billed those tokens. An empty disconnect is failed above.
            await prepared.settle(completion);
          }
        } catch (error) {
          // Upstream failed mid-stream. Bill for what it already produced (the provider charged
          // us for those tokens); release only when nothing came back. Never re-throw at the socket.
          // Headers are already 200 (SSE), so the desktop only sees the failure if we write an
          // error event before ending — otherwise it treats the empty stream as success.
          const partial = producedOutput();
          await prepared.fail(error, partial ? { text, provider, model: upstreamModel, usage: finalUsage() } : undefined);
          request.log.warn({ err: error }, 'gateway stream ended early');
          write(sseErrorPayload(error, prepared.requestId, partial));
        } finally {
          heartbeat.stop();
          if (!reply.raw.writableEnded) reply.raw.end();
        }
        return reply;
      },
    );
  };
}
