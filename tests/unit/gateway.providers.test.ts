import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createManagedProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';

const baseConfig = {
  OPENROUTER_API_KEY: undefined,
  isProduction: false,
};

const input = (model = 'managed-plan') => ({
  model,
  messages: [{ role: 'user', content: 'hello' }],
});

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('managed gateway provider adapter', () => {
  it('keeps the deterministic local fallback for development and tests', async () => {
    const adapter = createManagedProviderAdapter(baseConfig);

    const completion = await adapter.complete(input());

    expect(completion).toMatchObject({
      provider: 'local',
      model: 'managed-plan',
      text: 'Strata managed response: hello',
    });
  });

  it('rejects the local fallback in production when no upstream is configured', async () => {
    const adapter = createManagedProviderAdapter({ ...baseConfig, isProduction: true });

    await expect(adapter.complete(input())).rejects.toSatisfy(
      (error: unknown) =>
        isAppError(error) &&
        error.statusCode === 502 &&
        error.code === 'managed_upstream_not_configured',
    );
    expect(() => adapter.stream?.(input())).toThrow(/Managed AI upstream is not configured/);
  });

  it('routes an already-resolved managed completion through OpenRouter', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'real answer' } }],
          usage: { prompt_tokens: 3, completion_tokens: 4 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({
      ...baseConfig,
      OPENROUTER_API_KEY: 'sk-or-test',
    });

    const completion = await adapter.complete(input('anthropic/claude-sonnet-4.6'));

    expect(completion).toMatchObject({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4.6',
      text: 'real answer',
      usage: { input_tokens: 3, output_tokens: 4 },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: 'anthropic/claude-sonnet-4.6',
      messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it('forwards a stable session and records OpenRouter prompt-cache usage', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'cached answer' } }],
          usage: { prompt_tokens: 20, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 12, cache_write_tokens: 8 } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });

    const completion = await adapter.complete({ ...input('anthropic/claude-sonnet-4.6'), sessionId: 'strata:test:chat' });

    expect(completion.usage).toMatchObject({ input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 12, cache_creation_input_tokens: 8 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ session_id: 'strata:test:chat', cache_control: { type: 'ephemeral' } });
    expect(new Headers(init.headers).has('X-OpenRouter-Cache')).toBe(false);
  });

  it('restricts managed fallback candidates and returns the actual served model', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ model: 'anthropic/claude-opus-4.7', choices: [{ message: { content: 'fallback answer' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });

    const completion = await adapter.complete({
      ...input('anthropic/claude-sonnet-4.6'),
      fallbackModels: ['google/gemini-3.5-flash', 'anthropic/claude-sonnet-4.6', 'anthropic/claude-opus-4.7'],
    });

    expect(completion.model).toBe('anthropic/claude-opus-4.7');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      models: ['anthropic/claude-sonnet-4.6', 'openrouter/auto'],
      plugins: [{ id: 'auto-router', allowed_models: ['google/gemini-3.5-flash', 'anthropic/claude-sonnet-4.6', 'anthropic/claude-opus-4.7'] }],
    });
  });

  it('streams a real completion for a directly named OpenRouter model', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: 'real answer' } }] }),
          'data: ' + JSON.stringify({ usage: { prompt_tokens: 3, completion_tokens: 4 } }),
          'data: [DONE]',
          '',
        ].join('\n\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });

    const events = await collect(adapter.stream!(input('openai/gpt-4o-mini')));

    expect(events).toEqual([
      { text: 'real answer', provider: 'openrouter', model: 'openai/gpt-4o-mini' },
      { provider: 'openrouter', model: 'openai/gpt-4o-mini', usage: { input_tokens: 3, output_tokens: 4 } },
    ]);
  });

  it('rejects tool requests unless an OpenRouter upstream is configured', async () => {
    const adapter = createManagedProviderAdapter(baseConfig);

    await expect(
      adapter.complete({
        ...input(),
        tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        isAppError(error) &&
        error.statusCode === 502 &&
        error.code === 'tool_provider_unsupported',
    );
  });

  it('converts Anthropic-style tool definitions to OpenAI function calls and rebuilds tool_use blocks', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: 'call_1', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }],
              },
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 3 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    const completion = await adapter.complete({
      model: 'managed-plan',
      system: 'system prompt',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'read file' }] }],
      tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
    });

    expect(completion).toMatchObject({ provider: 'openrouter', text: '', usage: { input_tokens: 7, output_tokens: 3 } });
    expect(completion.raw).toMatchObject({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }],
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'system prompt' });
    expect(body.tools).toEqual([
      { type: 'function', function: { name: 'read_file', description: undefined, parameters: { type: 'object', properties: {} } } },
    ]);
  });

  it('streams tool calls as Anthropic SSE events the desktop client can parse', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        [
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9', function: { name: 'web_search', arguments: '{"que' } }] } }] }),
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"caracas"}' } }] } }] }),
          'data: ' + JSON.stringify({ usage: { prompt_tokens: 12, completion_tokens: 6 } }),
          'data: [DONE]',
          '',
        ].join('\n\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    const events = await collect(adapter.stream!(input('openai/gpt-4o-mini')));

    expect(events.map((event) => event.raw)).toEqual([
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call_9', name: 'web_search' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"caracas"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 12, output_tokens: 6 } },
    ]);
  });

  it('preserves tool_use/tool_result history on the second agent turn', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'the file says hi' } }], usage: { prompt_tokens: 20, completion_tokens: 5 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    await adapter.complete({
      model: 'managed-plan',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'read file' }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'hi' }] },
      ],
      tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages).toEqual([
      { role: 'user', content: 'read file' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'hi' },
    ]);
  });

  it('throws a typed upstream error when OpenRouter rejects the stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Provider returned error', metadata: { raw: 'in_flight_budget_exhausted' } } }), {
          status: 402,
          headers: { 'content-type': 'application/json', 'retry-after': '120' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });

    await expect(collect(adapter.stream!(input('google/gemini-3.5-flash')))).rejects.toMatchObject({
      status: 503,
      upstreamStatus: 402,
      recoverable: true,
      code: 'managed_provider_busy',
      retryAfter: 120,
    });
  });

  it('aborts the OpenRouter fetch when the caller signal aborts before any token', async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted', 'AbortError'));
      });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    const controller = new AbortController();
    const pending = adapter.complete({ ...input('anthropic/claude-opus-4.7'), signal: controller.signal });
    controller.abort('client_disconnected');

    await expect(pending).rejects.toMatchObject({ code: 'client_disconnected', statusCode: 499 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('maps an upstream deadline abort to upstream_timeout', async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    const controller = new AbortController();
    const pending = adapter.complete({ ...input('anthropic/claude-opus-4.7'), signal: controller.signal });
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));

    await expect(pending).rejects.toMatchObject({ code: 'upstream_timeout', statusCode: 504 });
  });

  it('marks a mid-stream abort as partial output and does not invent a completion', async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
          init.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('The operation was aborted', 'AbortError'));
          });
        },
      });
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENROUTER_API_KEY: 'sk-or-test' });
    const controller = new AbortController();
    const iterator = adapter.stream!({ ...input('anthropic/claude-opus-4.7'), signal: controller.signal })[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ value: { text: 'partial' } });
    controller.abort('client_disconnected');

    await expect(iterator.next()).rejects.toMatchObject({ code: 'client_disconnected', statusCode: 499, partialOutput: true });
  });
});
