import type { AnthropicFallbackPlan } from './gateway.anthropic-policy.js';
import type { AppConfig } from '../../core/config.js';
import { createAppError } from '../../core/errors.js';
import { contentText } from './gateway.openai-format.js';
import type { ProviderMessage } from './gateway.openai-format.js';
import { hasTools, openRouterCompletion, openRouterStream } from './gateway.openrouter.js';
import type { ReasoningEffort } from './gateway.options.js';
import { estimateInputTokens, estimateTokens } from './gateway.tokens.js';
export type { ProviderContentBlock, ProviderMessage } from './gateway.openai-format.js';
export interface ProviderCompletionInput {
  model: string;
  /** Exact OpenRouter models permitted if the primary needs a managed fallback. */
  fallbackModels?: string[];
  requestId?: string;
  anthropicFallback?: AnthropicFallbackPlan;
  messages: ProviderMessage[];
  system?: string;
  tools?: unknown[];
  maxTokens?: number;
  sessionId?: string;
  /** Aborted when the desktop disconnects, the upstream deadline passes or an agent job is cancelled. */
  signal?: AbortSignal;
  /** OpenRouter `reasoning.effort`; omitted means the provider default. */
  reasoningEffort?: ReasoningEffort;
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

export { openRouterUpstreamError } from './gateway.provider-errors.js';
export type { ManagedProviderError as UpstreamStreamFailure } from './gateway.provider-errors.js';

function lastUserMessage(messages: ProviderMessage[]): string {
  const message = [...messages].reverse().find((candidate) => candidate.role === 'user') ?? messages.at(-1);
  return message ? contentText(message.content) : '';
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
