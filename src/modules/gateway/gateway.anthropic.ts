import { createAppError, payloadTooLarge } from '../../core/errors.js';
import { anthropicCostMicros, type AnthropicFallbackPlan } from './gateway.anthropic-policy.js';
import { anthropicRequest } from './gateway.anthropic-request.js';
import { anthropicUsage, invalidAnthropicResponse, parseAnthropicStream } from './gateway.anthropic-stream.js';
import type { AnthropicBudgetRepository } from './gateway.anthropic-budget.repository.js';
import { contentText, toolCallsToSseEvents } from './gateway.openai-format.js';
import type { ProviderCompletionInput, ProviderUsage } from './gateway.providers.js';
import { parseRetryAfter } from './gateway.provider-errors.js';
import { upstreamAbortError } from './gateway.stream-lifetime.js';

const BASE = 'https://api.anthropic.com/v1/messages';
const MAX_INPUT_TOKENS = 80_000;
const MAX_IN_FLIGHT = 2;

async function anthropicJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    throw invalidAnthropicResponse();
  }
}
type Attempt = { requestId: string; plan: AnthropicFallbackPlan; reason: string };
type Message = { model?: string; content?: unknown[]; stop_reason?: string; usage?: Partial<ProviderUsage> };

function anthropicError(response: Response) {
  const status = response.status;
  const busy = status === 429 || status >= 500;
  return Object.assign(createAppError({
    code: busy ? 'managed_provider_busy' : 'managed_provider_error',
    statusCode: busy ? 503 : 502,
    message: 'Claude fallback could not complete the request.',
  }), {
    recoverable: busy, upstreamStatus: status, limitSource: 'anthropic', retryAfter: parseRetryAfter(response.headers.get('retry-after')),
  });
}

export function createAnthropicFallback(deps: {
  apiKey: string;
  dailyLimitMicros: number;
  monthlyLimitMicros: number;
  budget: AnthropicBudgetRepository;
  lease: { acquire(requestId: string, slots: number): Promise<void>; release(requestId: string): Promise<void> };
  log(fields: Record<string, unknown>, message: string): void;
}) {
  let retryAt = 0;

  async function post(body: object, signal: AbortSignal, path = '') {
    try {
      return await fetch(BASE + path, {
        method: 'POST', signal,
        headers: { 'x-api-key': deps.apiKey, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw upstreamAbortError(signal, false) ?? error;
    }
  }

  async function reconcile(attempt: Attempt, usage: ProviderUsage) {
    const costMicros = anthropicCostMicros(attempt.plan.model, usage);
    await deps.budget.settle(attempt.requestId, costMicros);
    deps.log({ event: 'managed_anthropic_completion', requestId: attempt.requestId, provider: 'anthropic',
      model: attempt.plan.model, reason: attempt.reason, costMicros, ...usage }, 'Claude fallback completed');
  }

  async function open(input: ProviderCompletionInput, attempt: Attempt, stream: boolean) {
    const request = anthropicRequest(input, attempt.plan);
    const deadline = AbortSignal.timeout(90_000);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    const counted = await post(request, signal, '/count_tokens');
    if (!counted.ok) {
      await counted.body?.cancel().catch(() => undefined);
      throw anthropicError(counted);
    }
    const { input_tokens: inputTokens } = await anthropicJson<{ input_tokens: number }>(counted);
    if (!Number.isSafeInteger(inputTokens) || inputTokens < 1) throw invalidAnthropicResponse();
    // Counting is an estimate. Keep a buffer and stay well below the higher-priced Haiku tier.
    const reservedInput = Math.ceil(inputTokens * 1.2) + 256;
    if (reservedInput > MAX_INPUT_TOKENS) {
      throw payloadTooLarge('Claude fallback context limit exceeded. Start a shorter turn.', 'managed_context_limit');
    }
    const maxTokens = Math.min(input.maxTokens ?? 1024, attempt.plan.maxTokens);
    const bookedMicros = anthropicCostMicros(attempt.plan.model, { input_tokens: reservedInput, output_tokens: maxTokens });
    const reserved = await deps.budget.reserve({
      requestId: attempt.requestId, model: attempt.plan.model, reason: attempt.reason, bookedMicros,
    }, deps.dailyLimitMicros, deps.monthlyLimitMicros);
    if (!reserved) throw createAppError({
      code: 'managed_fallback_budget_exhausted', statusCode: 503, message: 'Claude fallback has reached its spending limit.',
    });

    if (signal.aborted) {
      await deps.budget.settle(attempt.requestId, 0);
      throw upstreamAbortError(signal, false);
    }
    const response = await post({ ...request, max_tokens: maxTokens, stream }, signal);
    const providerRequestId = response.headers.get('request-id');
    if (providerRequestId) {
      try {
        await deps.budget.identify(attempt.requestId, providerRequestId);
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      // Client errors and throttling are definitive refusals. A server error can have incurred spend.
      if (response.status < 500) await deps.budget.settle(attempt.requestId, 0);
      throw anthropicError(response);
    }
    return { response, signal, model: request.model, tools: new Set(request.tools?.map(({ name }) => name)) };
  }

  async function acquire(requestId: string) {
    if (Date.now() < retryAt) throw Object.assign(createAppError({
      code: 'managed_provider_busy', statusCode: 503, message: 'Claude fallback is temporarily unavailable.',
    }), { recoverable: true, retryAfter: Math.ceil((retryAt - Date.now()) / 1000), limitSource: 'anthropic' });
    await deps.lease.acquire(requestId, MAX_IN_FLIGHT);
  }

  function coolDown(error: unknown) {
    const e = error as { upstreamStatus?: number; retryAfter?: number };
    if (e?.upstreamStatus === 429 || (e?.upstreamStatus ?? 0) >= 500 || [401, 403].includes(e?.upstreamStatus ?? 0)) {
      retryAt = Date.now() + Math.min(e.retryAfter ?? 60, 900) * 1000;
    }
  }

  return {
    async complete(input: ProviderCompletionInput, attempt: Attempt) {
      await acquire(attempt.requestId);
      try {
        const { response, model, tools } = await open(input, attempt, false);
        const result = await anthropicJson<Message>(response);
        if (result.model !== model || !Array.isArray(result.content)) throw invalidAnthropicResponse();
        const usage = anthropicUsage(result.usage);
        await reconcile(attempt, usage);
        const content = result.content.filter((block) => {
          const value = block as { type?: string; name?: string } | null;
          if (value?.type === 'tool_use' && !tools.has(value.name ?? '')) throw invalidAnthropicResponse();
          return value?.type === 'tool_use' || value?.type === 'text';
        });
        return { text: contentText(content), provider: 'anthropic', model: attempt.plan.model, usage,
          ...(result.stop_reason === 'tool_use' ? { raw: { type: 'message', content, stop_reason: result.stop_reason, usage } } : {}) };
      } catch (error) {
        coolDown(error);
        throw error;
      } finally {
        await deps.lease.release(attempt.requestId);
      }
    },
    async *stream(input: ProviderCompletionInput, attempt: Attempt) {
      await acquire(attempt.requestId);
      let signal: AbortSignal | undefined;
      let hasText = false;
      const identity = { provider: 'anthropic', model: attempt.plan.model };
      try {
        const started = await open(input, attempt, true);
        signal = started.signal;
        if (!started.response.body) throw invalidAnthropicResponse();
        for await (const event of parseAnthropicStream(started.response.body, started.model)) {
          if ('text' in event) {
            hasText = true;
            yield { ...identity, text: event.text };
            continue;
          }
          await reconcile(attempt, event.usage);
          if (event.toolCalls.some(({ function: fn }) => !started.tools.has(fn.name))) throw invalidAnthropicResponse();
          const events = event.toolCalls.length
            ? toolCallsToSseEvents(event.toolCalls, event.usage)
            : [{ type: 'message_delta', delta: { stop_reason: event.stopReason }, usage: event.usage }];
          for (const raw of events) {
            yield { ...identity, raw, usage: event.usage };
          }
        }
      } catch (error) {
        coolDown(error);
        throw upstreamAbortError(signal, hasText) ?? error;
      } finally {
        await deps.lease.release(attempt.requestId);
      }
    },
  };
}
export type AnthropicFallback = ReturnType<typeof createAnthropicFallback>;
