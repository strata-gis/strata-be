import { badRequest } from '../../core/errors.js';
import { normalizeGatewayMessages } from './gateway.history.js';
import { CLAUDE_API_MODELS, type AnthropicFallbackPlan } from './gateway.anthropic-policy.js';
import { contentText, toOpenAiTools, type ProviderMessage } from './gateway.openai-format.js';
import type { ProviderCompletionInput } from './gateway.providers.js';

const MAX_HISTORY_MESSAGES = 32;

function contentBlock(value: unknown): unknown[] {
  if (!value || typeof value !== 'object') return [];
  const block = value as Record<string, unknown>;
  switch (block.type) {
    case 'image_url': {
      const url = (block.image_url as { url?: string } | undefined)?.url;
      const match = /^data:([^;,]+);base64,(.*)$/u.exec(url ?? '');
      return match ? [{ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } }] : [];
    }
    case 'tool_result':
      return [{
        type: block.type, tool_use_id: block.tool_use_id,
        content: Array.isArray(block.content) ? block.content.flatMap(contentBlock) : block.content,
        is_error: block.is_error,
      }];
    case 'tool_use':
      return [{ type: block.type, name: block.name, id: block.id, input: block.input ?? {} }];
    case 'image':
      return [{ type: block.type, source: block.source }];
    default:
      return typeof block.text === 'string' && block.text ? [{ type: 'text', text: block.text }] : [];
  }
}

function startsWithToolResult(message: ProviderMessage | undefined): boolean {
  return message?.role === 'user' && Array.isArray(message.content)
    && message.content.some((block) => (block as { type?: string } | null)?.type === 'tool_result');
}

function countRounds(messages: ProviderMessage[]): number {
  return messages.filter((message) => message.role === 'assistant' && Array.isArray(message.content)
    && message.content.some((block) => (block as { type?: string } | null)?.type === 'tool_use')).length;
}

export function anthropicRequest(input: ProviderCompletionInput, plan: AnthropicFallbackPlan) {
  const systemMessage = input.messages.find(({ role }) => role === 'system');
  const system = systemMessage ? contentText(systemMessage.content) : input.system;
  const history = input.messages.filter(({ role }) => role === 'user' || role === 'assistant');
  const start = Math.max(0, history.length - MAX_HISTORY_MESSAGES);
  const boundary = start > 0 && startsWithToolResult(history[start]) ? start - 1 : start;
  const messages = normalizeGatewayMessages(history.slice(boundary)).flatMap((message) => {
    if (typeof message.content === 'string') return message.content ? [message] : [];
    const content = message.content.flatMap(contentBlock);
    if (message.role === 'user') {
      // Anthropic requires tool results before any text or image in the same turn.
      content.sort((a, b) => Number((b as { type: string }).type === 'tool_result') - Number((a as { type: string }).type === 'tool_result'));
    }
    return content.length ? [{ role: message.role, content }] : [];
  });
  if (!messages.length) throw badRequest('Claude fallback requires a user turn', 'validation_error');
  const tools = countRounds(history) >= plan.toolRounds ? [] : toOpenAiTools(input.tools ?? []).flatMap((tool) => {
    const fn = (tool as { function?: { name?: string; description?: string; parameters?: unknown } } | null)?.function;
    return fn?.name ? [{ name: fn.name, description: fn.description, input_schema: fn.parameters ?? { type: 'object' } }] : [];
  });
  return {
    model: CLAUDE_API_MODELS[plan.model],
    messages,
    ...(system ? { system } : {}),
    ...(tools.length ? { tools } : {}),
    output_config: { effort: 'low' },
    ...(input.reasoningEffort === 'none' ? { thinking: { type: 'disabled' } } : {}),
  };
}
