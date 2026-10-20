import { contentText } from './gateway.openai-format.js';
import type { ProviderCompletionInput } from './gateway.providers.js';

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateInputTokens(input: Pick<ProviderCompletionInput, 'messages' | 'system'>): number {
  const messagesTokens = input.messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), 0);
  return messagesTokens + (input.system ? estimateTokens(input.system) : 0);
}
