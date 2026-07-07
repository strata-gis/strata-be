import { describe, expect, it } from 'vitest';
import { toOpenAiMessages } from '../../src/modules/gateway/gateway.openai-format.js';

const PNG_BASE64 = 'iVBORw0KGgo=';

describe('toOpenAiMessages', () => {
  it('passes plain string messages through and injects the system prompt once', () => {
    const messages = toOpenAiMessages({
      system: 'system prompt',
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(messages).toEqual([
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'hello' },
    ]);
  });

  it('converts a full agent turn: tool_use → assistant tool_calls, tool_result → role:"tool"', () => {
    const messages = toOpenAiMessages({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'read the file' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Reading it now.' },
            { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'call_1', content: 'file contents' },
            { type: 'text', text: 'now summarize it' },
          ],
        },
      ],
    });

    expect(messages).toEqual([
      { role: 'user', content: 'read the file' },
      {
        role: 'assistant',
        content: 'Reading it now.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'file contents' },
      { role: 'user', content: 'now summarize it' },
    ]);
  });

  it('sends null assistant content when the turn is tool_use only', () => {
    const messages = toOpenAiMessages({
      messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'call_2', name: 'zoom_map', input: {} }] }],
    });

    expect(messages).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'zoom_map', arguments: '{}' } }],
      },
    ]);
  });

  it('extracts text from an array tool_result and reattaches its images as a user message', () => {
    const messages = toOpenAiMessages({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_3',
              content: [
                { type: 'text', text: 'screenshot attached' },
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
              ],
            },
          ],
        },
      ],
    });

    expect(messages).toEqual([
      { role: 'tool', tool_call_id: 'call_3', content: 'screenshot attached' },
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}` } }],
      },
    ]);
  });

  it('converts user image blocks to image_url parts instead of dropping them', () => {
    const messages = toOpenAiMessages({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'what is on this map?' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG_BASE64 } },
          ],
        },
      ],
    });

    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is on this map?' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${PNG_BASE64}` } },
        ],
      },
    ]);
  });
});
