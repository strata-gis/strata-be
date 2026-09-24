import type { AppConfig } from '../../core/config.js';
import { createAppError } from '../../core/errors.js';
import { contentText, toOpenAiMessages, toOpenAiTools, toolCallsToRawMessage, toolCallsToSseEvents } from './gateway.openai-format.js';
import type { ProviderContentBlock, ProviderMessage } from './gateway.openai-format.js';
import { readSseData } from './gateway.sse.js';

export type { ProviderContentBlock, ProviderMessage } from './gateway.openai-format.js';

export interface ProviderCompletionInput {
  model: string;
  /** Exact OpenRouter models permitted if the primary needs a managed fallback. */
  fallbackModels?: string[];
  messages: ProviderMessage[];
  system?: string;
  tools?: unknown[];
  maxTokens?: number;
  sessionId?: string;
}

export interface ProviderUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface ProviderCompletion {
  text: string;
  provider: string;
  model: string;
  usage: ProviderUsage;
  raw?: unknown;
}

export interface ProviderStreamEvent {
  text?: string;
  raw?: unknown;
  provider: string;
  model: string;
  usage?: ProviderUsage;
}

export interface GatewayProviderAdapter {
  complete(input: ProviderCompletionInput): Promise<ProviderCompletion>;
  stream?: (input: ProviderCompletionInput) => AsyncIterable<ProviderStreamEvent>;
}

// The managed gateway routes every upstream request through OpenRouter — a single provider gives
// one catalog, one pricing source (pricing-sync), and one tool-calling contract to maintain.
type ProviderConfig = Pick<AppConfig, 'OPENROUTER_API_KEY' | 'isProduction'>;

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const AUTO_ROUTER_MODEL = 'openrouter/auto';

export type UpstreamStreamFailure = Error & {
  status?: number;
  retryAfter?: number;
};

function parseOpenRouterErrorMessage(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; metadata?: { raw?: string } } };
    const message = parsed.error?.message?.trim();
    const raw = parsed.error?.metadata?.raw?.trim();
    if (message && raw && !message.includes(raw)) return `${message} (${raw})`;
    if (message) return message;
  } catch {
    /* ignore malformed JSON */
  }
  return undefined;
}

export function openRouterUpstreamError(status: number, body: string, retryAfterHeader: string | null): UpstreamStreamFailure {
  const parsed = parseOpenRouterErrorMessage(body);
  const error = new Error(parsed ?? `openrouter upstream failed with ${status}`) as UpstreamStreamFailure;
  error.status = status;
  const retryAfter = Number.parseInt(retryAfterHeader ?? '', 10);
  if (Number.isFinite(retryAfter) && retryAfter >= 0) error.retryAfter = retryAfter;
  return error;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function lastUserMessage(messages: ProviderMessage[]): string {
  const message = [...messages].reverse().find((candidate) => candidate.role === 'user') ?? messages.at(-1);
  return message ? contentText(message.content) : '';
}

function estimateInputTokens(input: ProviderCompletionInput): number {
  const messagesTokens = input.messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), 0);
  return messagesTokens + (input.system ? estimateTokens(input.system) : 0);
}

function hasTools(input: ProviderCompletionInput): boolean {
  return (input.tools?.length ?? 0) > 0;
}

function toolsRequireOpenRouter(): never {
  throw createAppError({
    code: 'tool_provider_unsupported',
    statusCode: 502,
    message: 'Managed tool calling requires an OpenRouter upstream. Configure OPENROUTER_API_KEY or send a text-only request.',
  });
}

function managedUpstreamNotConfigured(): never {
  throw createAppError({
    code: 'managed_upstream_not_configured',
    statusCode: 502,
    message: 'Managed AI upstream is not configured for production. Set OPENROUTER_API_KEY.',
  });
}

function localCompletion(input: ProviderCompletionInput): ProviderCompletion {
  const prompt = lastUserMessage(input.messages);
  const text = `Strata managed response: ${prompt}`;
  return {
    text,
    provider: 'local',
    model: input.model,
    usage: { input_tokens: estimateInputTokens(input), output_tokens: estimateTokens(text) },
  };
}

async function parseJsonResponse<T>(response: Response, provider: string): Promise<T> {
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`${provider} upstream failed with ${response.status}: ${body.slice(0, 500)}`);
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

async function openRouterCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = input.model;
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const cacheControl = promptCacheControl(model);
  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...openRouterRoute(input),
      messages: toOpenAiMessages(input),
      ...(tools ? { tools } : {}),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
      ...(input.sessionId ? { session_id: input.sessionId } : {}),
      ...(cacheControl ? { cache_control: cacheControl } : {}),
    }),
  });
  const data = await parseJsonResponse<OpenRouterCompletionResponse>(response, 'openrouter');
  const message = data.choices?.[0]?.message;
  const usage = usageFromOpenRouter(data.usage, input, message?.content ?? '');
  const servedModel = data.model || model;
  if (message?.tool_calls && message.tool_calls.length > 0) {
    return { text: message.content ?? '', provider: 'openrouter', model: servedModel, usage, raw: toolCallsToRawMessage(message.tool_calls, usage) };
  }
  return { text: message?.content ?? '', provider: 'openrouter', model: servedModel, usage };
}

async function* openRouterStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> {
  const model = input.model;
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const cacheControl = promptCacheControl(model);
  const response = await fetch(OPENROUTER_URL, {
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
      ...(cacheControl ? { cache_control: cacheControl } : {}),
    }),
  });
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => '');
    throw openRouterUpstreamError(response.status, body, response.headers.get('retry-after'));
  }

  // OpenAI-style streaming sends tool_calls incrementally (by index); accumulate until usage arrives.
  const toolCallsByIndex = new Map<number, { id?: string; function?: { name?: string; arguments?: string } }>();
  let sawToolCalls = false;
  let servedModel = model;

  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data) as {
      model?: string;
      choices?: Array<{
        delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
      }>;
      usage?: OpenRouterUsage;
    };
    if (event.model) servedModel = event.model;
    const delta = event.choices?.[0]?.delta;
    if (delta?.content) yield { text: delta.content, provider: 'openrouter', model: servedModel };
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
}

async function compatibleCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion | null> {
  if (!config.OPENROUTER_API_KEY) {
    if (hasTools(input)) toolsRequireOpenRouter();
    return null;
  }
  return openRouterCompletion(config, input);
}

function compatibleCompletionStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> | null {
  if (!config.OPENROUTER_API_KEY) {
    if (hasTools(input)) toolsRequireOpenRouter();
    return null;
  }
  return openRouterStream(config, input);
}

export function createManagedProviderAdapter(config: ProviderConfig): GatewayProviderAdapter {
  return {
    async complete(input) {
      const completion = await compatibleCompletion(config, input);
      if (completion) return completion;
      if (config.isProduction) managedUpstreamNotConfigured();
      return localCompletion(input);
    },
    stream(input) {
      const upstreamStream = compatibleCompletionStream(config, input);
      if (upstreamStream) return upstreamStream;
      if (config.isProduction) managedUpstreamNotConfigured();
      return (async function* fallback() {
        const completion = localCompletion(input);
        yield { text: completion.text, provider: completion.provider, model: completion.model };
        yield { provider: completion.provider, model: completion.model, usage: completion.usage };
      })();
    },
  };
}
