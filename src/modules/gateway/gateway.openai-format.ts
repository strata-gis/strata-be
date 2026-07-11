import { randomUUID } from 'node:crypto';

export type ProviderContentBlock = unknown;

export interface ProviderMessage {
  role: string;
  content: string | ProviderContentBlock[];
}

export type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface OpenAiChatMessage {
  role: string;
  content: string | OpenAiContentPart[] | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export function contentText(content: string | ProviderContentBlock[]): string {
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

/** Anthropic image block (base64 or url source) → OpenAI image_url part; null when unreadable. */
function imageBlockToPart(record: Record<string, unknown>): OpenAiContentPart | null {
  const source = record.source as Record<string, unknown> | undefined;
  if (!source || typeof source !== 'object') return null;
  if (source.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string') {
    return { type: 'image_url', image_url: { url: `data:${source.media_type};base64,${source.data}` } };
  }
  if (source.type === 'url' && typeof source.url === 'string') {
    return { type: 'image_url', image_url: { url: source.url } };
  }
  return null;
}

/** Text and image blocks → OpenAI content parts. Unknown block shapes degrade to their text, if any. */
function blocksToParts(blocks: ProviderContentBlock[]): OpenAiContentPart[] {
  const parts: OpenAiContentPart[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const record = block as Record<string, unknown>;
    if (record.type === 'image') {
      const part = imageBlockToPart(record);
      if (part) parts.push(part);
      continue;
    }
    if (typeof record.text === 'string' && record.text) parts.push({ type: 'text', text: record.text });
    else if (typeof record.content === 'string' && record.content) parts.push({ type: 'text', text: record.content });
  }
  return parts;
}

/** Plain string when text-only (widest provider compat), parts array once images are involved. */
function partsToContent(parts: OpenAiContentPart[]): string | OpenAiContentPart[] {
  if (parts.every((part) => part.type === 'text')) {
    return parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
  }
  return parts;
}

function toolUseToCall(record: Record<string, unknown>): { id: string; type: 'function'; function: { name: string; arguments: string } } {
  return {
    id: typeof record.id === 'string' ? record.id : randomUUID(),
    type: 'function',
    function: {
      name: typeof record.name === 'string' ? record.name : '',
      arguments: JSON.stringify(record.input ?? {}),
    },
  };
}

/** Assistant turn: text blocks become content, tool_use blocks become OpenAI tool_calls. */
function assistantMessage(blocks: ProviderContentBlock[]): OpenAiChatMessage {
  const toolCalls = blocks
    .filter((block): block is Record<string, unknown> => !!block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use')
    .map(toolUseToCall);
  const text = contentText(blocks.filter((block) => (block as Record<string, unknown> | null)?.type !== 'tool_use'));
  if (toolCalls.length === 0) return { role: 'assistant', content: text };
  return { role: 'assistant', content: text || null, tool_calls: toolCalls };
}

/**
 * User turn: each tool_result block becomes a `role: 'tool'` message (they must directly follow the
 * assistant tool_calls message), remaining text/image blocks are grouped into one trailing user
 * message. Images inside a tool_result join that user message too — OpenAI tool messages are
 * text-only.
 */
function userMessages(blocks: ProviderContentBlock[]): OpenAiChatMessage[] {
  const toolMessages: OpenAiChatMessage[] = [];
  const parts: OpenAiContentPart[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const record = block as Record<string, unknown>;
    if (record.type === 'tool_result') {
      const resultContent = record.content;
      const resultText = typeof resultContent === 'string' ? resultContent : contentText((resultContent as ProviderContentBlock[]) ?? []);
      toolMessages.push({
        role: 'tool',
        tool_call_id: typeof record.tool_use_id === 'string' ? record.tool_use_id : '',
        content: resultText,
      });
      if (Array.isArray(resultContent)) {
        parts.push(...blocksToParts(resultContent).filter((part) => part.type === 'image_url'));
      }
      continue;
    }
    parts.push(...blocksToParts([block]));
  }
  if (parts.length === 0) return toolMessages;
  return [...toolMessages, { role: 'user', content: partsToContent(parts) }];
}

/**
 * Converts the Anthropic-style history the gateway's callers send (text/image/tool_use/tool_result
 * content blocks) into OpenRouter's OpenAI-compatible shape. Losing the structured blocks breaks the
 * agent loop from the second turn on — the model needs tool_calls + role:'tool' pairs to see what it
 * already did.
 */
export function toOpenAiMessages(input: { messages: ProviderMessage[]; system?: string }): OpenAiChatMessage[] {
  const messages = input.messages.flatMap((message): OpenAiChatMessage[] => {
    if (typeof message.content === 'string') return [{ role: message.role, content: message.content }];
    if (message.role === 'assistant') return [assistantMessage(message.content)];
    if (message.role === 'system') return [{ role: 'system', content: contentText(message.content) }];
    return userMessages(message.content);
  });
  if (input.system && !messages.some((message) => message.role === 'system')) {
    return [{ role: 'system', content: input.system }, ...messages];
  }
  return messages;
}

/** Default `items` for array properties missing them (Gemini rejects bare `type: "array"`). */
function defaultArrayItems(propertyName?: string): Record<string, unknown> {
  if (propertyName === 'layer_ids') return { type: 'string' };
  if (propertyName === 'split_line') {
    return {
      oneOf: [
        { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
        { type: 'array', items: { type: 'number' } },
      ],
    };
  }
  return { type: 'string' };
}

/**
 * Recursively ensures JSON Schema array nodes include `items`. Strata Desktop historically emitted
 * `{ type: "array", description }` without `items`, which Google Gemini rejects via OpenRouter.
 */
export function normalizeJsonSchema(schema: unknown, propertyName?: string): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  const record = schema as Record<string, unknown>;
  const normalized: Record<string, unknown> = { ...record };

  if (record.type === 'array' && record.items === undefined) {
    normalized.items = defaultArrayItems(propertyName);
  }

  if (record.properties && typeof record.properties === 'object') {
    const properties: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(record.properties as Record<string, unknown>)) {
      properties[name] = normalizeJsonSchema(value, name);
    }
    normalized.properties = properties;
  }

  if (record.items !== undefined && record.items !== normalized.items) {
    normalized.items = normalizeJsonSchema(record.items);
  }

  for (const combinator of ['oneOf', 'anyOf', 'allOf'] as const) {
    if (Array.isArray(record[combinator])) {
      normalized[combinator] = (record[combinator] as unknown[]).map((entry) => normalizeJsonSchema(entry));
    }
  }

  return normalized;
}

/**
 * The gateway's callers describe tools Anthropic-style (`{ name, description, input_schema }`);
 * OpenRouter's chat/completions endpoint expects OpenAI function-calling shape. Entries already in
 * that shape (`{ type: 'function', function: {...} }`) pass through unchanged.
 */
export function toOpenAiTools(tools: unknown[]): unknown[] {
  return tools.map((tool) => {
    if (!tool || typeof tool !== 'object') return tool;
    const record = tool as Record<string, unknown>;
    if (record.type === 'function' && record.function) {
      const fn = record.function as Record<string, unknown>;
      if (fn.parameters) {
        return { ...record, function: { ...fn, parameters: normalizeJsonSchema(fn.parameters) } };
      }
      return record;
    }
    if (typeof record.name !== 'string') return record;
    const parameters = normalizeJsonSchema(record.input_schema ?? { type: 'object', properties: {} });
    return {
      type: 'function',
      function: {
        name: record.name,
        description: typeof record.description === 'string' ? record.description : undefined,
        parameters,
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

/**
 * Streaming equivalent of toolCallsToRawMessage: the desktop client's stream parser only understands
 * Anthropic SSE event types (content_block_start / input_json_delta / content_block_stop /
 * message_delta) — a synthetic `type:'message'` blob is silently ignored and the agent loop stalls.
 */
export function toolCallsToSseEvents(
  toolCalls: Array<{ id?: string; function?: { name?: string; arguments?: string } }>,
  usage: { input_tokens: number; output_tokens: number },
): unknown[] {
  const events: unknown[] = [];
  toolCalls.forEach((call, index) => {
    events.push({
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: call.id ?? randomUUID(), name: call.function?.name ?? '' },
    });
    events.push({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: call.function?.arguments ?? '{}' },
    });
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage });
  return events;
}

/** Rebuilds an Anthropic-style tool_use message so the SimpleFormat contract stays provider-agnostic. */
export function toolCallsToRawMessage(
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
