import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../../core/config.js';
import { createAppError } from '../../core/errors.js';
import { readSseData } from './gateway.sse.js';

export type ProviderContentBlock = unknown;

export interface ProviderMessage {
  role: string;
  content: string | ProviderContentBlock[];
}

export interface ProviderCompletionInput {
  model: string;
  messages: ProviderMessage[];
  system?: string;
  tools?: unknown[];
  maxTokens?: number;
}

export interface ProviderCompletion {
  text: string;
  provider: string;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
  raw?: unknown;
}

export interface ProviderStreamEvent {
  text?: string;
  raw?: unknown;
  provider: string;
  model: string;
  usage?: { input_tokens: number; output_tokens: number };
}

export interface GatewayProviderAdapter {
  complete(input: ProviderCompletionInput): Promise<ProviderCompletion>;
  stream?: (input: ProviderCompletionInput) => AsyncIterable<ProviderStreamEvent>;
}

// The managed gateway routes every upstream request through OpenRouter — a single provider gives
// one catalog, one pricing source (pricing-sync), and one tool-calling contract to maintain.
type ProviderConfig = Pick<AppConfig, 'OPENROUTER_API_KEY' | 'MANAGED_PLAN_UPSTREAM_MODEL' | 'isProduction'>;

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MANAGED_MODEL = 'anthropic/claude-sonnet-4.6';

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function contentText(content: string | ProviderContentBlock[]): string {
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

function lastUserMessage(messages: ProviderMessage[]): string {
  const message = [...messages].reverse().find((candidate) => candidate.role === 'user') ?? messages.at(-1);
  return message ? contentText(message.content) : '';
}

function estimateInputTokens(input: ProviderCompletionInput): number {
  const messagesTokens = input.messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), 0);
  return messagesTokens + (input.system ? estimateTokens(input.system) : 0);
}

function upstreamModel(config: ProviderConfig, inputModel: string): string {
  return inputModel === 'managed-plan' ? config.MANAGED_PLAN_UPSTREAM_MODEL || DEFAULT_MANAGED_MODEL : inputModel;
}

/** OpenRouter's chat/completions is OpenAI-compatible: a `system` message plus role/content strings. */
function toOpenAiMessages(input: ProviderCompletionInput): Array<{ role: string; content: string }> {
  const messages = input.messages.map((message) => ({ role: message.role, content: contentText(message.content) }));
  if (input.system && !messages.some((message) => message.role === 'system')) {
    return [{ role: 'system', content: input.system }, ...messages];
  }
  return messages;
}

/**
 * The gateway's callers describe tools Anthropic-style (`{ name, description, input_schema }`);
 * OpenRouter's chat/completions endpoint expects OpenAI function-calling shape. Entries already in
 * that shape (`{ type: 'function', function: {...} }`) pass through unchanged.
 */
function toOpenAiTools(tools: unknown[]): unknown[] {
  return tools.map((tool) => {
    if (!tool || typeof tool !== 'object') return tool;
    const record = tool as Record<string, unknown>;
    if (record.type === 'function' && record.function) return record;
    if (typeof record.name !== 'string') return record;
    return {
      type: 'function',
      function: {
        name: record.name,
        description: typeof record.description === 'string' ? record.description : undefined,
        parameters: record.input_schema ?? { type: 'object', properties: {} },
      },
    };
  });
}

function safeParseJsonObject(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Rebuilds an Anthropic-style tool_use message so the SimpleFormat contract stays provider-agnostic. */
function toolCallsToRawMessage(
  toolCalls: Array<{ id?: string; function?: { name?: string; arguments?: string } }>,
  usage: { input_tokens: number; output_tokens: number },
) {
  return {
    type: 'message',
    content: toolCalls.map((call) => ({
      type: 'tool_use',
      id: call.id ?? randomUUID(),
      name: call.function?.name ?? '',
      input: safeParseJsonObject(call.function?.arguments),
    })),
    stop_reason: 'tool_use',
    usage,
  };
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

interface OpenRouterCompletionResponse {
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function openRouterCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = upstreamModel(config, input.model);
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: toOpenAiMessages(input),
      ...(tools ? { tools } : {}),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    }),
  });
  const data = await parseJsonResponse<OpenRouterCompletionResponse>(response, 'openrouter');
  const message = data.choices?.[0]?.message;
  const usage = {
    input_tokens: data.usage?.prompt_tokens ?? estimateInputTokens(input),
    output_tokens: data.usage?.completion_tokens ?? estimateTokens(message?.content ?? ''),
  };
  if (message?.tool_calls && message.tool_calls.length > 0) {
    return { text: message.content ?? '', provider: 'openrouter', model, usage, raw: toolCallsToRawMessage(message.tool_calls, usage) };
  }
  return { text: message?.content ?? '', provider: 'openrouter', model, usage };
}

async function* openRouterStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> {
  const model = upstreamModel(config, input.model);
  const tools = hasTools(input) ? toOpenAiTools(input.tools!) : undefined;
  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAiMessages(input),
      ...(tools ? { tools } : {}),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    }),
  });
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => '');
    throw new Error(`openrouter upstream failed with ${response.status}: ${body.slice(0, 500)}`);
  }

  // OpenAI-style streaming sends tool_calls incrementally (by index); accumulate until usage arrives.
  const toolCallsByIndex = new Map<number, { id?: string; function?: { name?: string; arguments?: string } }>();
  let sawToolCalls = false;

  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data) as {
      choices?: Array<{
        delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const delta = event.choices?.[0]?.delta;
    if (delta?.content) yield { text: delta.content, provider: 'openrouter', model };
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
      const usage = {
        input_tokens: event.usage.prompt_tokens ?? estimateInputTokens(input),
        output_tokens: event.usage.completion_tokens ?? 0,
      };
      if (sawToolCalls) {
        yield { raw: toolCallsToRawMessage([...toolCallsByIndex.values()], usage), provider: 'openrouter', model, usage };
      } else {
        yield { provider: 'openrouter', model, usage };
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
