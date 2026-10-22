import { describe, expect, it, vi } from 'vitest';
import { createAppError, isAppError } from '../../src/core/errors.js';
import { createGatewayService, estimateGatewayInputTokens } from '../../src/modules/gateway/gateway.service.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const user = {
  id: 'user_1',
  email: 'user@example.com',
  tier: 'FREE',
  status: 'ACTIVE',
} as UserContext;

function makeGatewayService(
  provider: GatewayProviderAdapter,
  allowedTools: string[] = [],
  allowedModels: string[] = ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'],
  extra: { cooldown?: { check: () => Promise<void>; record: (error: unknown) => Promise<void> }; leases?: { acquire: (requestId: string) => Promise<void>; release: (requestId: string) => Promise<void> }; hold?: ReturnType<typeof vi.fn> } = {},
) {
  const release = vi.fn(async () => undefined);
  const quoteCredits = vi.fn(async () => 10);
  const hold = extra.hold ?? vi.fn(async () => 'hold_1');
  const authorizeWorkspace = vi.fn(async () => ({ role: 'owner', workspace: { id: 'ws_1' } })) as never;
  const service = createGatewayService({
    provider,
    cooldown: extra.cooldown,
    leases: extra.leases,
    creditsService: {
      resolveAccountId: vi.fn(async () => 'account_1'),
      affordableOutputTokens: vi.fn(async (_account: string, _model: string, _input: number, requested: number) => requested),
      quoteCredits,
      hold,
      release,
      settle: vi.fn(async () => undefined),
    } as never,
    featureFlagsService: {
      getFeatures: vi.fn(async () => ({
        allowedModels,
        allowedTools,
        rateLimitPerMin: 60,
      })),
    } as never,
    rateLimitRepository: {
      hit: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })),
    } as never,
    eventsService: {
      ingest: vi.fn(async () => undefined),
    },
    authorizeWorkspace,
  });
  return { service, release, quoteCredits, authorizeWorkspace, hold };
}

describe('gateway service streaming', () => {
  it('releases the credit hold when stream creation fails before headers are sent', async () => {
    const provider: GatewayProviderAdapter = {
      async complete() {
        throw new Error('not used');
      },
      stream() {
        throw createAppError({
          code: 'managed_upstream_not_configured',
          statusCode: 502,
          message: 'Managed AI upstream is not configured for production.',
        });
      },
    };
    const { service, release } = makeGatewayService(provider);

    await expect(
      service.prepareStream(user, {
        model: 'managed-plan',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }],
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        isAppError(error) &&
        error.statusCode === 502 &&
        error.code === 'managed_upstream_not_configured',
    );

    expect(release).toHaveBeenCalledWith('hold_1');
  });

  it('caps a tool turn below the curated text ceiling', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const provider: GatewayProviderAdapter = { complete };
    const { service } = makeGatewayService(provider, ['read_file']);

    await service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: 'read the file' }],
      tools: [{ name: 'read_file' }],
      max_tokens: 99_999,
    });

    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 8_192 }));
  });

  it('keeps a text-only request at the model ceiling and caps the same model when tools are present', async () => {
    const complete = vi.fn(async ({ model }: { model: string }) => ({ text: 'ok', provider: 'test', model, usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete }, ['read_file'], ['anthropic/claude-sonnet-5.5']);
    const withTools = await service.prepare(user, {
      model: 'anthropic/claude-sonnet-5.5',
      stream: false,
      messages: [{ role: 'user', content: 'inspect the layer' }],
      tools: [{ name: 'read_file' }],
      max_tokens: 32_768,
    });
    expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'anthropic/claude-sonnet-5.5', maxTokens: 8_192 }));
    await withTools.release();

    const textOnly = await service.prepare(user, {
      model: 'anthropic/claude-sonnet-5.5',
      stream: false,
      messages: [{ role: 'user', content: 'inspect the layer' }],
      max_tokens: 32_768,
    });
    expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'anthropic/claude-sonnet-5.5', maxTokens: 16_384 }));
    await textOnly.release();
  });

  it('serves a retired model id saved by an older desktop on its successor', async () => {
    const complete = vi.fn(async ({ model }: { model: string }) => ({ text: 'ok', provider: 'test', model, usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete }, [], ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5']);
    for (const [retired, successor] of [
      ['anthropic/claude-opus-4.7', 'anthropic/claude-sonnet-5.5'],
      ['google/gemini-3.5-flash', 'anthropic/claude-haiku-5.5'],
    ] as const) {
      const result = await service.prepare(user, { model: retired, stream: false, messages: [{ role: 'user', content: 'hello' }] });
      expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({ model: successor }));
      await result.settle();
    }
  });

  it('does not reserve credits when the provider funding cooldown is already active', async () => {
    const complete = vi.fn();
    const hold = vi.fn(async () => 'hold_1');
    const { service } = makeGatewayService({ complete }, [], ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], {
      hold,
      cooldown: {
        check: async () => {
          throw Object.assign(createAppError({
            code: 'managed_provider_funding_required', statusCode: 503,
            message: 'The managed AI provider account requires operator attention. This is unrelated to your Strata credits.',
          }), { recoverable: false });
        },
        record: async () => undefined,
      },
    });
    await expect(service.prepare(user, {
      model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'hello' }],
    })).rejects.toMatchObject({ code: 'managed_provider_funding_required', recoverable: false });
    expect(hold).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('releases the in-flight slot when the provider call fails and when the turn settles', async () => {
    const releaseSlot = vi.fn(async () => undefined);
    const { service } = makeGatewayService({
      complete: async () => { throw new Error('upstream down'); },
    }, [], ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], { leases: { acquire: vi.fn(async () => undefined), release: releaseSlot } });
    await expect(service.prepare(user, {
      model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'hello' }],
    })).rejects.toThrow('upstream down');
    expect(releaseSlot).toHaveBeenCalledTimes(1);

    const { service: ok } = makeGatewayService({
      complete: async ({ model }) => ({ text: 'ok', provider: 'test', model, usage: { input_tokens: 1, output_tokens: 1 } }),
    }, [], ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], { leases: { acquire: vi.fn(async () => undefined), release: releaseSlot } });
    const started = await ok.prepare(user, {
      model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'hello' }],
    });
    await started.settle();
    expect(releaseSlot).toHaveBeenCalledTimes(2);
  });

  it('keeps manually selected Lite and Standard profiles for authorization, pricing, and runtime ceilings', async () => {
    const complete = vi.fn(async ({ model }: { model: string }) => ({ text: 'ok', provider: 'test', model, usage: { input_tokens: 1, output_tokens: 1 } }));
    const provider: GatewayProviderAdapter = { complete };
    const profiles: Array<[string, number]> = [
      ['anthropic/claude-haiku-5.5', 16_384],
      ['anthropic/claude-sonnet-5.5', 16_384],
    ];
    const { service, quoteCredits } = makeGatewayService(provider, ['read_file'], profiles.map(([model]) => model));

    for (const [model, maxTokens] of profiles) {
      const result = await service.prepare(user, {
        model,
        stream: false,
        messages: [{ role: 'user', content: 'inspect the file' }],
        tools: [{ name: 'read_file' }],
        max_tokens: 1024,
      });
      expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({ model, maxTokens: 1024 }));
      await result.settle();
      expect(quoteCredits).toHaveBeenLastCalledWith(model, 1, 1);
    }
  });

  it('allows namespaced MCP tools that are outside the tier catalog', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete }, ['read_file']);
    const result = await service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: 'geocode Ferrara' }],
      tools: [{ name: 'read_file' }, { name: 'mcp__nominatim__geocode' }],
    });
    expect(complete).toHaveBeenCalledTimes(1);
    await result.release();
  });

  it('drops catalog tools that the tier does not include and keeps the rest', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete }, ['read_file']);
    const result = await service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: 'run code' }],
      tools: [{ name: 'read_file' }, { name: 'run_python' }, { name: 'mcp__nominatim__geocode' }],
    });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      tools: [{ name: 'read_file' }, { name: 'mcp__nominatim__geocode' }],
    }));
    await result.release();
  });

  it('streams without the tools that the tier does not include', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete }, ['read_file']);
    const result = await service.prepareStream(user, {
      model: 'managed-plan',
      stream: true,
      messages: [{ role: 'user', content: 'run code' }],
      tools: [{ name: 'run_python' }],
    });
    for await (const _event of result.stream) { /* drain */ }
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ tools: [] }));
    await result.release();
  });

  it('authorizes a persisted workspace before consulting policy or calling the provider', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service, authorizeWorkspace } = makeGatewayService({ complete });
    await service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      workspaceId: 'ws_1',
      sessionId: 'session_1',
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect(authorizeWorkspace).toHaveBeenCalledWith(user, 'ws_1', 'write');
    expect(authorizeWorkspace.mock.invocationCallOrder[0]).toBeLessThan(complete.mock.invocationCallOrder[0]);
  });

  it('accepts normalized image input and rejects malformed or oversized images before the provider', async () => {
    const complete = vi.fn(async () => ({ text: 'ok', provider: 'test', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } }));
    const { service } = makeGatewayService({ complete });
    const accepted = await service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }],
    });
    expect(complete).toHaveBeenCalledTimes(1);
    await accepted.release();

    await expect(service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/gif', data: 'AAAA' } }] }],
    })).rejects.toMatchObject({ statusCode: 422, code: 'image_mime_invalid' });

    const oversized = Buffer.alloc(1_500 * 1024 + 1).toString('base64');
    await expect(service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: oversized } }] }],
    })).rejects.toMatchObject({ statusCode: 413, code: 'image_too_large' });

    const image = { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } };
    await expect(service.prepare(user, {
      model: 'managed-plan',
      stream: false,
      messages: [{ role: 'user', content: [image, image, image, image, image] }],
    })).rejects.toMatchObject({ statusCode: 413, code: 'too_many_images' });
    expect(complete).toHaveBeenCalledTimes(1);
  });
});

describe('gateway credit hold estimate', () => {
  it('holds ceil(utf8Bytes/2)+512 instead of bytes*2+4096', async () => {
    const complete = vi.fn(async ({ model }: { model: string }) => ({
      text: 'ok',
      provider: 'test',
      model,
      usage: { input_tokens: 1, output_tokens: 1 },
    }));
    const { service, quoteCredits } = makeGatewayService({ complete }, ['read_file']);
    const payload = {
      model: 'managed-plan',
      stream: false as const,
      system: 'sys',
      messages: [{ role: 'user', content: 'hello world' }],
      tools: [{ name: 'read_file' }],
      max_tokens: 1024,
    };
    const estimated = estimateGatewayInputTokens(payload);
    const bytes = Buffer.byteLength(JSON.stringify({
      system: payload.system,
      messages: payload.messages,
      tools: payload.tools,
    }), 'utf8');
    expect(estimated).toBe(Math.max(1, Math.ceil(bytes / 2) + 512));
    expect(estimated).toBeLessThan(bytes * 2 + 4096);
    // Densest real agent turn measured: 2.19 bytes per token. The hold must still cover it.
    expect(estimated).toBeGreaterThanOrEqual(Math.ceil(bytes / 2.19));

    const result = await service.prepare(user, payload);
    expect(quoteCredits).toHaveBeenNthCalledWith(1, 'anthropic/claude-sonnet-5.5', estimated, 1024);
    await result.settle();
    expect(quoteCredits).toHaveBeenLastCalledWith('anthropic/claude-sonnet-5.5', 1, 1);
  });

  it('caps a bulky payload well below the previous byte*2 hold', () => {
    const bulky = {
      system: 'a'.repeat(20_000),
      messages: [{ role: 'user', content: 'b'.repeat(20_000) }],
      tools: [{ name: 'read_file', description: 'c'.repeat(5_000) }],
    };
    const bytes = Buffer.byteLength(JSON.stringify(bulky), 'utf8');
    const next = estimateGatewayInputTokens(bulky);
    expect(next).toBeLessThan((bytes * 2 + 4096) / 4);
    expect(next).toBeLessThanOrEqual(128_000);
  });
});
