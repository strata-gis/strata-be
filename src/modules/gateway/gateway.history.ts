import type { ProviderContentBlock, ProviderMessage } from './gateway.openai-format.js';

export const MAX_TOOL_RESULT_CHARS = 50_000;

function record(block: ProviderContentBlock): Record<string, unknown> | null {
  return block && typeof block === 'object' ? (block as Record<string, unknown>) : null;
}

function toolUseId(block: ProviderContentBlock): string | null {
  const value = record(block);
  return value?.type === 'tool_use' && typeof value.id === 'string' && value.id ? value.id : null;
}

function toolResultId(block: ProviderContentBlock): string | null {
  const value = record(block);
  return value?.type === 'tool_result' && typeof value.tool_use_id === 'string' && value.tool_use_id ? value.tool_use_id : null;
}

function truncationMarker(text: string): string {
  const prefixLimit = Math.max(0, MAX_TOOL_RESULT_CHARS - 180);
  return JSON.stringify({
    truncated: true,
    original_characters: text.length,
    content: text.slice(0, prefixLimit),
    note: 'Tool result was truncated. Request a narrower query, page, or summary before continuing.',
  });
}

function cappedToolResult(block: ProviderContentBlock): ProviderContentBlock {
  const value = record(block);
  if (!value || value.type !== 'tool_result') return block;
  const content = value.content;
  const serialized = typeof content === 'string' ? content : JSON.stringify(content ?? '');
  if (serialized.length <= MAX_TOOL_RESULT_CHARS) return block;
  return { ...value, content: truncationMarker(serialized) };
}

/**
 * Repairs interrupted Anthropic-style agent histories before converting them to
 * OpenAI tool calls. A tool result must have one preceding tool_use, and each
 * tool_use must have exactly one result; otherwise OpenRouter rejects the turn.
 */
export function normalizeGatewayMessages(messages: ProviderMessage[]): ProviderMessage[] {
  const pending = new Set<string>();
  const acceptedResults = new Set<string>();

  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!message || !Array.isArray(message.content)) {
      pending.clear();
      continue;
    }

    if (message.role === 'assistant') {
      // A new assistant turn closes any unfinished tool round. Results from a
      // cancelled/continued turn must not be attached to an older tool_use.
      pending.clear();
      for (const block of message.content) {
        const useId = toolUseId(block);
        if (useId) pending.add(useId);
      }
      continue;
    }

    if (message.role !== 'user' || pending.size === 0) {
      pending.clear();
      continue;
    }

    let containsNonToolContent = false;
    for (let blockIndex = 0; blockIndex < message.content.length; blockIndex += 1) {
      const block = message.content[blockIndex];
      const resultId = toolResultId(block);
      if (resultId && pending.has(resultId)) {
        acceptedResults.add(`${messageIndex}:${blockIndex}`);
        pending.delete(resultId);
      } else if (!resultId) {
        containsNonToolContent = true;
      }
    }
    // A normal user continuation starts the next turn, so no later result can
    // legitimately belong to this assistant tool_use round.
    if (containsNonToolContent) pending.clear();
  }

  const matchedToolUseIds = new Set<string>();
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!message) continue;
    if (message.role !== 'user' || !Array.isArray(message.content)) continue;
    message.content.forEach((block, blockIndex) => {
      if (!acceptedResults.has(`${messageIndex}:${blockIndex}`)) return;
      const id = toolResultId(block);
      if (id) matchedToolUseIds.add(id);
    });
  }

  return messages
    .map((message, messageIndex): ProviderMessage | null => {
      if (!message) return null;
      if (!Array.isArray(message.content)) return message;
      const blocks = message.content.flatMap((block, blockIndex): ProviderContentBlock[] => {
        if (message.role === 'assistant') {
          const id = toolUseId(block);
          if (id && !matchedToolUseIds.has(id)) return [];
        }
        if (message.role === 'user' && toolResultId(block) && !acceptedResults.has(`${messageIndex}:${blockIndex}`)) return [];
        return [cappedToolResult(block)];
      });
      if (blocks.length === 0 && message.content.length > 0) return null;
      return { ...message, content: blocks };
    })
    .filter((message): message is ProviderMessage => message !== null);
}
