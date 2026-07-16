import { describe, expect, it } from 'vitest';
import { MAX_TOOL_RESULT_CHARS, normalizeGatewayMessages } from '../../src/modules/gateway/gateway.history.js';

describe('gateway history normalizer', () => {
  it('drops orphan tool results and unmatched tool calls while keeping complete rounds', () => {
    const messages = normalizeGatewayMessages([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'orphan', content: 'bad' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'missing', name: 'read_file', input: {} }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'ok', name: 'read_file', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ok', content: 'file contents' }] },
    ]);

    expect(messages).toEqual([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'ok', name: 'read_file', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ok', content: 'file contents' }] },
    ]);
  });

  it('caps oversized tool output with a valid JSON marker', () => {
    const messages = normalizeGatewayMessages([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'ok', name: 'query_features', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ok', content: 'x'.repeat(1_000_000) }] },
    ]);

    const content = (messages[1]!.content as Array<Record<string, unknown>>)[0]!.content as string;
    expect(content.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    expect(JSON.parse(content)).toMatchObject({ truncated: true, original_characters: 1_000_000 });
  });

  it('does not reconnect a tool result after a continued turn', () => {
    const messages = normalizeGatewayMessages([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'cancelled', name: 'download_file', input: {} }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Stopped.' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'cancelled', content: 'late result' }] },
    ]);

    expect(messages).toEqual([{ role: 'assistant', content: [{ type: 'text', text: 'Stopped.' }] }]);
  });
});
