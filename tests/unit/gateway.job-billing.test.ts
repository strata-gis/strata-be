import { describe, expect, it, vi } from 'vitest';
import { createGatewayService } from '../../src/modules/gateway/gateway.service.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const user = { id: 'user_1', email: 'user@example.com', tier: 'FREE', status: 'ACTIVE' } as UserContext;

function makeService(provider: GatewayProviderAdapter, opts: { quote?: number; budgetTokens?: number } = {}) {
  const credits = {
    resolveAccountId: vi.fn(async () => 'account_1'),
    affordableOutputTokens: vi.fn(async (_a: string, _m: string, _i: number, requested: number) => requested),
    outputTokensWithinBudget: vi.fn(async (_m: string, _i: number, requested: number) => Math.min(requested, opts.budgetTokens ?? requested)),
    quoteCredits: vi.fn(async () => opts.quote ?? 3),
    hold: vi.fn(async () => 'hold_1'),
    release: vi.fn(async () => undefined),
    settle: vi.fn(async () => undefined),
  };
  const service = createGatewayService({
    provider,
    creditsService: credits as never,
    featureFlagsService: { getFeatures: vi.fn(async () => ({ allowedModels: ['managed-plan', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], allowedTools: [], rateLimitPerMin: 60 })) } as never,
    rateLimitRepository: { hit: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })) } as never,
    eventsService: { ingest: vi.fn(async () => undefined) },
    authorizeWorkspace: vi.fn() as never,
  });
  return { service, credits };
}

const completion = { text: '{"summary":"ok"}', provider: 'test', model: 'anthropic/claude-sonnet-5.5', usage: { input_tokens: 100, output_tokens: 50 } };
const input = { model: 'managed-plan', stream: false, persist: false, messages: [{ role: 'user', content: 'summarize' }] };

describe('gateway agent-job billing', () => {
  it('reserves nothing per call, fits the response to the job budget and returns the credits used', async () => {
    const complete = vi.fn(async () => completion);
    const { service, credits } = makeService({ complete }, { quote: 3, budgetTokens: 400 });
    const result = await service.prepare(user, { ...input, max_tokens: 1024 }, { billing: { kind: 'agent_job', jobId: 'job_1', maxCredits: 5 } });

    expect(credits.hold).not.toHaveBeenCalled();
    expect(credits.affordableOutputTokens).not.toHaveBeenCalled();
    expect(credits.outputTokensWithinBudget).toHaveBeenCalledWith(expect.any(String), expect.any(Number), expect.any(Number), 5);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 400 }));
    await expect(result.settle()).resolves.toBe(3);
    expect(credits.settle).not.toHaveBeenCalled();
    await result.release();
    expect(credits.release).not.toHaveBeenCalled();
  });

  it('never reports more credits than the job budget allows', async () => {
    const { service } = makeService({ complete: vi.fn(async () => completion) }, { quote: 9 });
    const result = await service.prepare(user, input, { billing: { kind: 'agent_job', jobId: 'job_1', maxCredits: 4 } });
    await expect(result.settle()).resolves.toBe(4);
  });

  it('refuses a call when the remaining budget cannot buy a useful response', async () => {
    const complete = vi.fn(async () => completion);
    const { service } = makeService({ complete }, { budgetTokens: 10 });
    await expect(service.prepare(user, input, { billing: { kind: 'agent_job', jobId: 'job_1', maxCredits: 1 } }))
      .rejects.toMatchObject({ statusCode: 402, code: 'agent_job_budget_exhausted' });
    expect(complete).not.toHaveBeenCalled();
  });

  it('passes the abort signal to the provider', async () => {
    const controller = new AbortController();
    const complete = vi.fn(async () => completion);
    const { service } = makeService({ complete });
    await service.prepare(user, input, { signal: controller.signal, billing: { kind: 'agent_job', jobId: 'job_1', maxCredits: 5 }, reasoningEffort: 'minimal' });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal, reasoningEffort: 'minimal' }));
  });

  it('keeps the per-request hold for interactive calls and returns the settled credits', async () => {
    const { service, credits } = makeService({ complete: vi.fn(async () => completion) }, { quote: 2 });
    const result = await service.prepare(user, input);
    expect(credits.hold).toHaveBeenCalled();
    await expect(result.settle()).resolves.toBe(2);
    expect(credits.settle).toHaveBeenCalledWith('hold_1', 2);
  });
});
