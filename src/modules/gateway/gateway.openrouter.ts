import { serviceUnavailable } from '../../core/errors.js';
import type { AppConfig } from '../../core/config.js';
import { openRouterUpstreamError } from './gateway.provider-errors.js';
import { toOpenAiMessages, toOpenAiTools, toolCallsToRawMessage, toolCallsToSseEvents } from './gateway.openai-format.js';
import type { ProviderCompletion, ProviderCompletionInput, ProviderStreamEvent, ProviderUsage } from './gateway.providers.js';
import { readSseData } from './gateway.sse.js';
import { upstreamAbortError } from './gateway.stream-lifetime.js';
import { estimateInputTokens, estimateTokens } from './gateway.tokens.js';

// OpenRouter upstream: request routing, prompt caching, usage normalization, completion and streaming.
type ProviderConfig = Pick<AppConfig, 'OPENROUTER_API_KEY'>;

export function hasTools(input: ProviderCompletionInput): boolean {
  return (input.tools?.length ?? 0) > 0;
}

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const CONNECTION_FAILURES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

function openRouterConnectionError(error: unknown, signal?: AbortSignal) {
  const aborted = upstreamAbortError(signal, false);
  if (aborted) return aborted;
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  if (cause?.code && CONNECTION_FAILURES.has(cause.code)) {
    // These failures occur before sending the request body. A generic socket error or
    // deadline can happen after the request was accepted and must not trigger replay.
    return Object.assign(serviceUnavailable('OpenRouter could not be reached.', 'managed_provider_error'), {
      rejectedBeforeGeneration: true, upstreamStatus: 503, recoverable: true,
    });
  }
  return error;
}

const AUTO_ROUTER_MODEL = 'openrouter/auto';

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw Object.assign(openRouterUpstreamError(response.status, body, response.headers.get('retry-after')), { rejectedBeforeGeneration: true });
  }
  return (await response.json()) as T;
}

interface OpenRouterUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_write_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  input_tokens_details?: { cached_tokens?: number };
}

interface OpenRouterCompletionResponse {
  error?: { code?: number };
  model?: string;
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> };
  }>;
  usage?: OpenRouterUsage;
}

function openRouterRoute(input: ProviderCompletionInput): Record<string, unknown> {
  const allowedModels = [...new Set(input.fallbackModels ?? [])].filter(Boolean);
  if (allowedModels.length <= 1 || !allowedModels.some((model) => model !== input.model)) {
    return { model: input.model };
  }
  return {
    models: [input.model, AUTO_ROUTER_MODEL],
    plugins: [{ id: 'auto-router', allowed_models: allowedModels }],
  };
}

function usageFromOpenRouter(usage: OpenRouterUsage | undefined, input: ProviderCompletionInput, outputText = ''): ProviderUsage {
  const cacheRead = usage?.cache_read_input_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens;
  const cacheCreation = usage?.cache_creation_input_tokens ?? usage?.cache_write_tokens ?? usage?.prompt_tokens_details?.cache_write_tokens;
  return {
    input_tokens: usage?.prompt_tokens ?? estimateInputTokens(input),
    output_tokens: usage?.completion_tokens ?? estimateTokens(outputText),
    ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreation !== undefined ? { cache_creation_input_tokens: cacheCreation } : {}),
  };
}

function promptCacheControl(model: string): { type: 'ephemeral' } | undefined {
  // Anthropic models accept OpenRouter's top-level explicit cache-control
  // contract. Other providers are left to their documented implicit cache
  // behavior; an unsupported explicit breakpoint can make routing fail.
  return model.startsWith('anthropic/') ? { type: 'ephemeral' } : undefined;
}

export async function openRouterCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = input.model;
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const cacheControl = promptCacheControl(model);
  let response: Response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...openRouterRoute(input),
        messages: toOpenAiMessages(input),
        ...(tools ? { tools } : {}),
        ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
        ...(input.sessionId ? { session_id: input.sessionId } : {}),
        ...(input.reasoningEffort ? { reasoning: { effort: input.reasoningEffort } } : {}),
        ...(cacheControl ? { cache_control: cacheControl } : {}),
      }),
      signal: input.signal,
    });
  } catch (failure) {
    throw openRouterConnectionError(failure, input.signal);
  }
  const data = await parseJsonResponse<OpenRouterCompletionResponse>(response);
  if (data.error) throw openRouterUpstreamError(data.error.code ?? 502, JSON.stringify(data), response.headers.get('retry-after'));
  const message = data.choices?.[0]?.message;
  const usage = usageFromOpenRouter(data.usage, input, message?.content ?? '');
  const servedModel = data.model || model;
  if (message?.tool_calls && message.tool_calls.length > 0) {
    return { text: message.content ?? '', provider: 'openrouter', model: servedModel, usage, raw: toolCallsToRawMessage(message.tool_calls, usage) };
  }
  return { text: message?.content ?? '', provider: 'openrouter', model: servedModel, usage };
}

export async function* openRouterStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> {
  const model = input.model;
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const cacheControl = promptCacheControl(model);
  let response: Response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...openRouterRoute(input),
        stream: true,
        stream_options: { include_usage: true },
        messages: toOpenAiMessages(input),
        ...(tools ? { tools } : {}),
        ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
        ...(input.sessionId ? { session_id: input.sessionId } : {}),
        ...(input.reasoningEffort ? { reasoning: { effort: input.reasoningEffort } } : {}),
        ...(cacheControl ? { cache_control: cacheControl } : {}),
      }),
      signal: input.signal,
    });
  } catch (failure) {
    throw openRouterConnectionError(failure, input.signal);
  }
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => '');
    throw Object.assign(openRouterUpstreamError(response.status, body, response.headers.get('retry-after')), { rejectedBeforeGeneration: true });
  }

  // OpenAI-style streaming sends tool_calls incrementally (by index); accumulate until usage arrives.
  const toolCallsByIndex = new Map<number, { id?: string; function?: { name?: string; arguments?: string } }>();
  let sawToolCalls = false;
  let sawContent = false;
  let sawUsage = false;
  let servedModel = model;

  try {
  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data) as {
      error?: { code?: number };
      model?: string;
      choices?: Array<{
        delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
      }>;
      usage?: OpenRouterUsage;
    };
    if (event.error) {
      const error = openRouterUpstreamError(event.error.code ?? 502, data, response.headers.get('retry-after'));
      error.partialOutput = sawContent || sawToolCalls || sawUsage;
      error.rejectedBeforeGeneration = !error.partialOutput && !event.usage;
      throw error;
    }
    if (event.model) servedModel = event.model;
    const delta = event.choices?.[0]?.delta;
    if (delta?.content) {
      sawContent = true;
      yield { text: delta.content, provider: 'openrouter', model: servedModel };
    }
    for (const callDelta of delta?.tool_calls ?? []) {
      sawToolCalls = true;
      const index = callDelta.index ?? 0;
      const acc = toolCallsByIndex.get(index) ?? {};
      if (callDelta.id) acc.id = callDelta.id;
      if (callDelta.function?.name) acc.function = { ...acc.function, name: callDelta.function.name };
      if (callDelta.function?.arguments) {
        acc.function = { ...acc.function, arguments: (acc.function?.arguments ?? '') + callDelta.function.arguments };
      }
      toolCallsByIndex.set(index, acc);
    }
    if (event.usage) {
      sawUsage = true;
      const usage = usageFromOpenRouter(event.usage, input);
      if (sawToolCalls) {
        for (const sseEvent of toolCallsToSseEvents([...toolCallsByIndex.values()], usage)) {
          yield { raw: sseEvent, provider: 'openrouter', model: servedModel, usage };
        }
      } else {
        yield { provider: 'openrouter', model: servedModel, usage };
      }
    }
  }
  } catch (failure) {
    const aborted = upstreamAbortError(input.signal, sawContent || sawToolCalls);
    if (aborted) throw aborted;
    const error = failure instanceof Error ? failure : new Error('Upstream stream failed');
    if (sawContent || sawToolCalls) Object.assign(error, { partialOutput: true });
    throw error;
  }
}
