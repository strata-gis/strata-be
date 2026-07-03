import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createManagedProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';

const baseConfig = {
  OPENAI_API_KEY: undefined,
  ANTHROPIC_API_KEY: undefined,
  OPENROUTER_API_KEY: undefined,
  MANAGED_PLAN_UPSTREAM_MODEL: undefined,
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

  it('streams a real compatible completion when OpenRouter is absent but OpenAI is configured', async () => {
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
      isProduction: true,
      OPENAI_API_KEY: 'sk-test',
    });

    const events = await collect(adapter.stream!(input('gpt-4o-mini')));

    expect(events).toEqual([
      { text: 'real answer', provider: 'openai', model: 'gpt-4o-mini' },
      { provider: 'openai', model: 'gpt-4o-mini', usage: { input_tokens: 3, output_tokens: 4 } },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it('rejects tool requests unless an Anthropic upstream is configured', async () => {
    const adapter = createManagedProviderAdapter({ ...baseConfig, OPENAI_API_KEY: 'sk-test' });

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

  it('forwards Anthropic-style system, block messages, and tools to Anthropic', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          type: 'message',
          content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }],
          stop_reason: 'tool_use',
          usage: { input_tokens: 7, output_tokens: 3 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = createManagedProviderAdapter({ ...baseConfig, ANTHROPIC_API_KEY: 'sk-ant-test' });
    const completion = await adapter.complete({
      model: 'managed-plan',
      system: 'system prompt',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'read file' }] }],
      tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
    });

    expect(completion).toMatchObject({
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-latest',
      text: '',
      usage: { input_tokens: 7, output_tokens: 3 },
    });
    expect(completion.raw).toMatchObject({ stop_reason: 'tool_use' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: 'claude-3-5-sonnet-latest',
      system: 'system prompt',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'read file' }] }],
      tools: [{ name: 'read_file', input_schema: { type: 'object', properties: {} } }],
    });
  });
});
