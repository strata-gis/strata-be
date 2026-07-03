import type { AppConfig } from '../../core/config.js';
import { createAppError } from '../../core/errors.js';
import { readSseData } from './gateway.sse.js';

export interface ProviderMessage {
  role: string;
  content: string;
}

export interface ProviderCompletionInput {
  model: string;
  messages: ProviderMessage[];
  maxTokens?: number;
}

export interface ProviderCompletion {
  text: string;
  provider: string;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
}

export interface ProviderStreamEvent {
  text?: string;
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

function lastUserMessage(messages: ProviderMessage[]): string {
  return [...messages].reverse().find((message) => message.role === 'user')?.content ?? messages.at(-1)?.content ?? '';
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
  const inputTokens = input.messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  return {
    text,
    provider: 'local',
    model: input.model,
    usage: { input_tokens: inputTokens, output_tokens: estimateTokens(text) },
  };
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
  if (config.isProduction) {
    managedUpstreamNotConfigured();
  }
  return localCompletion(input);
}

async function compatibleCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion | null> {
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
      messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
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
      input_tokens: data.usage?.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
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
      messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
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
      input_tokens: data.usage?.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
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
      messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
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
          input_tokens: event.usage.prompt_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
          output_tokens: event.usage.completion_tokens ?? 0,
        },
      };
    }
  }
}

async function anthropicCompletion(config: ProviderConfig, input: ProviderCompletionInput): Promise<ProviderCompletion> {
  const model = upstreamModel(config, input.model, 'claude-3-5-sonnet-latest');
  const system = input.messages.find((message) => message.role === 'system')?.content;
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
      input_tokens: data.usage?.input_tokens ?? input.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
      output_tokens: data.usage?.output_tokens ?? estimateTokens(text),
    },
  };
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
