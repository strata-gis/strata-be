import { describe, expect, it, vi } from 'vitest';
import { createManagedProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
describe('OpenRouter reasoning effort', () => {
  it('sends reasoning.effort only when asked (agent jobs use none)', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ model: 'google/gemini-3.5-flash', choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    }));
    const adapter = createManagedProviderAdapter({ OPENROUTER_API_KEY: 'test-key', isProduction: false });
    await adapter.complete({ model: 'google/gemini-3.5-flash', messages: [{ role: 'user', content: 'x' }], reasoningEffort: 'minimal' });
    await adapter.complete({ model: 'google/gemini-3.5-flash', messages: [{ role: 'user', content: 'x' }] });
    await adapter.complete({ model: 'anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], reasoningEffort: 'none' });
    expect(bodies[0]!.reasoning).toEqual({ effort: 'minimal' });
    expect(bodies[1]!.reasoning).toBeUndefined();
    expect(bodies[2]!.reasoning).toEqual({ effort: 'none' });
    vi.unstubAllGlobals();
  });
});
