import { createAppError } from '../../core/errors.js';
import { readSseData } from './gateway.sse.js';
import type { ProviderUsage } from './gateway.providers.js';

type NativeUsage = Partial<ProviderUsage>;
interface StreamEvent {
  type?: string;
  index?: number;
  message?: { model?: string; usage?: NativeUsage };
  usage?: NativeUsage;
  content_block?: { type?: string; id?: string; name?: string; text?: string; input?: unknown };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
}

export function invalidAnthropicResponse() {
  return createAppError({ code: 'managed_provider_error', statusCode: 502, message: 'Claude returned an incomplete response.' });
}

export function anthropicUsage(usage: NativeUsage | undefined): ProviderUsage {
  const input = usage?.input_tokens;
  const output = usage?.output_tokens;
  const read = usage?.cache_read_input_tokens ?? 0;
  const write = usage?.cache_creation_input_tokens ?? 0;
  if (input === undefined || output === undefined || [input, output, read, write].some((n) => !Number.isSafeInteger(n) || n < 0)) {
    throw invalidAnthropicResponse();
  }
  return { input_tokens: input + read + write, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write };
}

type ToolCall = { id: string; function: { name: string; arguments: string } };
type ParsedEvent = { text: string } | { usage: ProviderUsage; toolCalls: ToolCall[]; stopReason?: string };

export async function* parseAnthropicStream(body: ReadableStream<Uint8Array>, expectedModel: string): AsyncIterable<ParsedEvent> {
  let usage: NativeUsage = {};
  let stopReason: string | undefined;
  let ended = false;
  let modelConfirmed = false;
  let usageConfirmed = false;
  const open = new Map<number, { id: string; name: string; json: string; initial: unknown }>();
  const toolCalls: ToolCall[] = [];
  for await (const raw of readSseData(body)) {
    let event: StreamEvent;
    try {
      event = JSON.parse(raw) as StreamEvent;
    } catch {
      throw invalidAnthropicResponse();
    }
    const index = event.index ?? -1;
    switch (event.type) {
      case 'message_start':
        if (event.message?.model !== expectedModel) throw invalidAnthropicResponse();
        modelConfirmed = true;
        usage = event.message.usage ?? {};
        break;
      case 'content_block_start': {
        const block = event.content_block;
        if (block?.type === 'text' && block.text) yield { text: block.text };
        if (block?.type === 'tool_use' && block.id && block.name) {
          open.set(index, { id: block.id, name: block.name, json: '', initial: block.input });
        }
        break;
      }
      case 'content_block_delta': {
        if (event.delta?.type === 'text_delta' && event.delta.text) yield { text: event.delta.text };
        const tool = open.get(index);
        if (tool && event.delta?.type === 'input_json_delta') tool.json += event.delta.partial_json ?? '';
        break;
      }
      case 'content_block_stop': {
        const tool = open.get(index);
        if (tool) {
          const args = tool.json ? JSON.parse(tool.json) as unknown : tool.initial ?? {};
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalidAnthropicResponse();
          toolCalls.push({ id: tool.id, function: { name: tool.name, arguments: JSON.stringify(args) } });
          open.delete(index);
        }
        break;
      }
      case 'message_delta':
        usage = { ...usage, ...event.usage };
        usageConfirmed ||= event.usage?.output_tokens !== undefined;
        stopReason = event.delta?.stop_reason ?? stopReason;
        break;
      case 'message_stop':
        ended = true;
        break;
      case 'error':
        throw invalidAnthropicResponse();
    }
    if (ended) break;
  }
  if (!ended || !modelConfirmed || !usageConfirmed || !stopReason || open.size
    || (stopReason === 'tool_use') !== (toolCalls.length > 0)) throw invalidAnthropicResponse();
  yield { usage: anthropicUsage(usage), toolCalls, stopReason };
}
