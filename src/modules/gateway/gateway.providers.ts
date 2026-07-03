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

type ProviderConfig = Pick<
  AppConfig,
  'OPENAI_API_KEY' | 'ANTHROPIC_API_KEY' | 'OPENROUTER_API_KEY' | 'MANAGED_PLAN_UPSTREAM_MODEL' | 'isProduction'
>;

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

function upstreamModel(config: ProviderConfig, inputModel: string, fallback: string): string {
  return inputModel === 'managed-plan' ? config.MANAGED_PLAN_UPSTREAM_MODEL || fallback : inputModel;
}

async function parseJsonResponse<T>(response: Response, provider: string): Promise<T> {
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`${provider} upstream failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  return (await response.json()) as T;
}

function localCompletion(input: ProviderCompletionInput): ProviderCompletion {
  const prompt = lastUserMessage(input.messages);
  const text = `Strata managed response: ${prompt}`;
  const inputTokens = input.messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), 0);
  return {
    text,
    provider: 'local',
    model: input.model,
    usage: { input_tokens: inputTokens, output_tokens: estimateTokens(text) },
  };
}

function hasTools(input: ProviderCompletionInput): boolean {
  return (input.tools?.length ?? 0) > 0;
}

function toolProviderUnsupported(): never {
  throw createAppError({
    code: 'tool_provider_unsupported',
    statusCode: 502,
    message: 'Managed tool calling requires an Anthropic upstream. Configure ANTHROPIC_API_KEY or send a text-only request.',
  });
}

function managedUpstreamNotConfigured(): never {
  throw createAppError({
    code: 'managed_upstream_not_configured',
    statusCode: 502,
    message:
      'Managed AI upstream is not configured for production. Set OPENROUTER_API_KEY or configure a compatible upstream provider key.',
  });
}

function localCompletionOrThrow(config: ProviderConfig, input: ProviderCompletionInput): ProviderCompletion {
  if (hasTools(input)) toolProviderUnsupported();
  if (config.isProduction) {
    managedUpstreamNotConfigured();
  }
  return localCompletion(input);
}

async function compatibleCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion | null> {
  if (hasTools(input)) {
    if (config.ANTHROPIC_API_KEY) return anthropicCompletion(config, input);
    toolProviderUnsupported();
  }
  if ((input.model === 'managed-plan' || input.model.startsWith('claude-')) && config.ANTHROPIC_API_KEY) {
    return anthropicCompletion(config, input);
  }
  if (input.model.startsWith('gpt-') && config.OPENAI_API_KEY) {
    return openAiCompletion(config, input);
  }
  if (config.OPENROUTER_API_KEY) {
    return openRouterCompletion(config, input);
  }
  return null;
}

function compatibleCompletionStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> | null {
  if (hasTools(input)) {
    if (config.ANTHROPIC_API_KEY) return anthropicStream(config, input);
    toolProviderUnsupported();
  }
  if (config.OPENROUTER_API_KEY) {
    return openRouterStream(config, input);
  }
  if ((input.model === 'managed-plan' || input.model.startsWith('claude-')) && config.ANTHROPIC_API_KEY) {
    return completionAsStream(anthropicCompletion(config, input));
  }
  if (input.model.startsWith('gpt-') && config.OPENAI_API_KEY) {
    return completionAsStream(openAiCompletion(config, input));
  }
  return null;
}

async function* completionAsStream(completionPromise: Promise<ProviderCompletion>): AsyncIterable<ProviderStreamEvent> {
  const completion = await completionPromise;
  yield { text: completion.text, provider: completion.provider, model: completion.model };
  yield { provider: completion.provider, model: completion.model, usage: completion.usage };
}

async function openAiCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = upstreamModel(config, input.model, 'gpt-4o-mini');
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: input.messages.map((message) => ({ role: message.role, content: contentText(message.content) })),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    }),
  });
  const data = await parseJsonResponse<{
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  }>(response, 'openai');
  return {
    text: data.choices?.[0]?.message?.content ?? '',
    provider: 'openai',
    model,
    usage: {
      input_tokens: data.usage?.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(contentText(m.content)), 0),
      output_tokens: data.usage?.completion_tokens ?? estimateTokens(data.choices?.[0]?.message?.content ?? ''),
    },
  };
}

async function openRouterCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = upstreamModel(config, input.model, 'openai/gpt-4o-mini');
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: input.messages.map((message) => ({ role: message.role, content: contentText(message.content) })),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    }),
  });
  const data = await parseJsonResponse<{
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  }>(response, 'openrouter');
  return {
    text: data.choices?.[0]?.message?.content ?? '',
    provider: 'openrouter',
    model,
    usage: {
      input_tokens: data.usage?.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(contentText(m.content)), 0),
      output_tokens: data.usage?.completion_tokens ?? estimateTokens(data.choices?.[0]?.message?.content ?? ''),
    },
  };
}

async function* openRouterStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> {
  const model = upstreamModel(config, input.model, 'openai/gpt-4o-mini');
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: input.messages.map((message) => ({ role: message.role, content: contentText(message.content) })),
      ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    }),
  });
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => '');
    throw new Error(`openrouter upstream failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data) as {
      choices?: Array<{ delta?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = event.choices?.map((choice) => choice.delta?.content ?? '').join('') ?? '';
    if (text) yield { text, provider: 'openrouter', model };
    if (event.usage) {
      yield {
        provider: 'openrouter',
        model,
        usage: {
          input_tokens: event.usage.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(contentText(m.content)), 0),
          output_tokens: event.usage.completion_tokens ?? 0,
        },
      };
    }
  }
}

async function anthropicCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = upstreamModel(config, input.model, 'claude-3-5-sonnet-latest');
  const system = input.system ?? contentText(input.messages.find((message) => message.role === 'system')?.content ?? '');
  const messages = input.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content,
    }));
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': config.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: input.maxTokens ?? 1024,
      ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
      ...(system ? { system } : {}),
    }),
  });
  const data = await parseJsonResponse<{
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  }>(response, 'anthropic');
  const text = data.content?.filter((item) => item.type === 'text').map((item) => item.text ?? '').join('') ?? '';
  return {
    text,
    provider: 'anthropic',
    model,
    usage: {
      input_tokens: data.usage?.input_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(contentText(m.content)), 0),
      output_tokens: data.usage?.output_tokens ?? estimateTokens(text),
    },
    raw: data,
  };
}

async function* anthropicStream(config: ProviderConfig, input: ProviderCompletionInput): AsyncIterable<ProviderStreamEvent> {
  const model = upstreamModel(config, input.model, 'claude-3-5-sonnet-latest');
  const system = input.system ?? contentText(input.messages.find((message) => message.role === 'system')?.content ?? '');
  const messages = input.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content,
    }));
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': config.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      stream: true,
      messages,
      max_tokens: input.maxTokens ?? 1024,
      ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
      ...(system ? { system } : {}),
    }),
  });
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => '');
    throw new Error(`anthropic upstream failed with ${response.status}: ${body.slice(0, 500)}`);
  }

  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data) as Record<string, unknown>;
    const eventType = typeof event.type === 'string' ? event.type : '';
    const message = event.message && typeof event.message === 'object' ? (event.message as Record<string, unknown>) : undefined;
    const delta = event.delta && typeof event.delta === 'object' ? (event.delta as Record<string, unknown>) : undefined;
    const usage = event.usage && typeof event.usage === 'object' ? (event.usage as Record<string, unknown>) : undefined;

    let text: string | undefined;
    if (eventType === 'content_block_delta' && delta?.type === 'text_delta' && typeof delta.text === 'string') {
      text = delta.text;
    }

    let parsedUsage: ProviderCompletion['usage'] | undefined;
    const usageObject = usage ?? (message?.usage && typeof message.usage === 'object' ? (message.usage as Record<string, unknown>) : undefined);
    if (usageObject) {
      const inputTokens = typeof usageObject.input_tokens === 'number' ? usageObject.input_tokens : 0;
      const outputTokens = typeof usageObject.output_tokens === 'number' ? usageObject.output_tokens : 0;
      if (inputTokens > 0 || outputTokens > 0) parsedUsage = { input_tokens: inputTokens, output_tokens: outputTokens };
    }

    const servedModel = typeof message?.model === 'string' ? message.model : model;
    yield { raw: event, text, provider: 'anthropic', model: servedModel, usage: parsedUsage };
  }
}

export function createManagedProviderAdapter(config: ProviderConfig): GatewayProviderAdapter {
  return {
    async complete(input) {
      return (await compatibleCompletion(config, input)) ?? localCompletionOrThrow(config, input);
    },
    stream(input) {
      const upstreamStream = compatibleCompletionStream(config, input);
      if (upstreamStream) return upstreamStream;
      if (config.isProduction) {
        managedUpstreamNotConfigured();
      }
      return (async function* fallback() {
        const completion = localCompletion(input);
        yield { text: completion.text, provider: completion.provider, model: completion.model };
        yield { provider: completion.provider, model: completion.model, usage: completion.usage };
      })();
    },
  };
}
