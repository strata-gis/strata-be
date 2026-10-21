import { describe, expect, it } from 'vitest';
import { validateGatewayImages } from '../../src/modules/gateway/gateway.images.js';
import { createGatewayService } from '../../src/modules/gateway/gateway.service.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const url = 'https://example.org/public';
const history = [
  { role: 'user', content: `Read ${url}` },
  { role: 'assistant', content: [{ type: 'tool_use', id: 'fetch_1', name: 'web_fetch', input: { url, nested: { type: 'image', source: { type: 'url', url } } } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fetch_1', content: JSON.stringify({ url, content: 'Public text' }) }] },
];
const user = { id: 'synthetic', tier: 'FREE', status: 'ACTIVE' } as UserContext;

function fixture() {
  const state = { holds: 0, providers: 0 };
  const service = createGatewayService({
    provider: {
      async complete() { state.providers++; return { text: 'ok', provider: 'fixture', model: 'anthropic/claude-haiku-5.5', usage: { input_tokens: 1, output_tokens: 1 } }; },
      async *stream() { state.providers++; yield { type: 'text', text: 'ok' } as never; },
    },
    creditsService: {
      affordableOutputTokens: async () => 1024,
      resolveAccountId: async () => 'synthetic', quoteCredits: async () => 1,
      hold: async () => { state.holds++; return 'hold'; },
    } as never,
    featureFlagsService: { getFeatures: async () => ({ allowedModels: ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], allowedTools: ['web_fetch'], rateLimitPerMin: 60 }) } as never,
    rateLimitRepository: { hit: async () => ({ allowed: true }) } as never,
    eventsService: { ingest: async () => undefined },
    authorizeWorkspace: (async () => undefined) as never,
  });
  return { service, state };
}

describe('managed content boundaries', () => {
  it.each([false, true])('continues completed web tools (stream=%s)', async (stream) => {
    const { service, state } = fixture();
    const input = { model: 'managed-plan', stream, messages: history, tools: [{ name: 'web_fetch', input_schema: { example: { url } } }] };
    if (stream) {
      const result = await service.prepareStream(user, input);
      for await (const _ of result.stream) { /* consume fixture */ }
    } else await service.prepare(user, input);
    expect(state).toEqual({ holds: 1, providers: 1 });
  });

  it.each([
    { type: 'image', source: { type: 'url', url } },
    { type: 'image_url', image_url: { url } },
    { type: 'tool_result', tool_use_id: 'fetch_1', content: [{ type: 'image', source: { type: 'url', url } }] },
  ])('rejects remote media before credits or provider dispatch', async (block) => {
    const { service, state } = fixture();
    const messages = [{ role: 'user', content: [block] }];
    // Validate direct tool results too, independent of history repair removing orphan results.
    expect(() => validateGatewayImages(messages)).toThrow(/Remote image/);
    await expect(service.prepare(user, { model: 'managed-plan', stream: false, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url } }] }] })).rejects.toMatchObject({ code: 'remote_content_not_allowed' });
    expect(state).toEqual({ holds: 0, providers: 0 });
  });

  it('accepts nested normalized media and ignores arbitrary tool data', () => {
    validateGatewayImages(history);
    validateGatewayImages([{ role: 'user', content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }] }] }]);
  });

  it('still rejects malformed base64, MIME, count and size', () => {
    const image = (data: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data } });
    const check = (content: unknown[]) => () => validateGatewayImages([{ role: 'user', content }]);
    expect(check([image('!bad')])).toThrow(/base64/);
    expect(check([image('aGVsbG8=', 'image/svg+xml')])).toThrow(/JPEG/);
    expect(check(Array(5).fill(image('aGVsbG8=')))).toThrow(/4 images/);
    expect(check([image(Buffer.alloc(1_500 * 1024 + 1).toString('base64'))])).toThrow(/1.5 MiB/);
  });
});
