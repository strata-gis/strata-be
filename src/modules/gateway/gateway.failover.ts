import { isAppError } from '../../core/errors.js';
import type { AnthropicFallback } from './gateway.anthropic.js';
import type { ProviderCooldownService } from './gateway.cooldown.service.js';
import type { ProviderLeaseService } from './gateway.lease.service.js';
import type { ManagedProviderError } from './gateway.provider-errors.js';
import type { GatewayProviderAdapter, ProviderCompletionInput } from './gateway.providers.js';
import { upstreamAbortError } from './gateway.stream-lifetime.js';

function rejectionReason(error: unknown): string | undefined {
  if (!isAppError(error)) return undefined;
  const upstream = error as Partial<ManagedProviderError>;
  if (upstream.partialOutput) return undefined;
  if (error.code === 'managed_provider_funding_required' || error.code === 'managed_provider_busy') return error.code;
  if (upstream.rejectedBeforeGeneration && (upstream.upstreamStatus === 429 || (upstream.upstreamStatus ?? 0) >= 500)) {
    return upstream.upstreamStatus === 429 ? 'openrouter_rate_limit' : 'openrouter_unavailable';
  }
  return undefined;
}

export function createPriorityProvider(deps: {
  primary: GatewayProviderAdapter;
  cooldown: ProviderCooldownService;
  leases: ProviderLeaseService;
  fallback: AnthropicFallback;
}): GatewayProviderAdapter {
  async function acquire(id: string) {
    await deps.cooldown.check();
    await deps.leases.acquire(id);
  }

  async function fallbackAttempt(input: ProviderCompletionInput, error: unknown) {
    if (isAppError(error) && (error as Partial<ManagedProviderError>).upstreamStatus) await deps.cooldown.record(error);
    const reason = rejectionReason(error);
    if (!reason || !input.requestId || !input.anthropicFallback) throw error;
    const aborted = upstreamAbortError(input.signal, false);
    if (aborted) throw aborted;
    return { requestId: input.requestId, plan: input.anthropicFallback, reason };
  }

  return {
    async complete(input) {
      const id = input.requestId!;
      try {
        await acquire(id);
        try {
          return await deps.primary.complete(input);
        } finally {
          await deps.leases.release(id);
        }
      } catch (error) {
        return deps.fallback.complete(input, await fallbackAttempt(input, error));
      }
    },
    async *stream(input) {
      const id = input.requestId!;
      let started = false;
      try {
        await acquire(id);
        try {
          // The managed OpenRouter adapter always provides a stream.
          for await (const event of deps.primary.stream!(input)) {
            started = true;
            yield event;
          }
        } finally {
          await deps.leases.release(id);
        }
      } catch (error) {
        if (started) {
          if (isAppError(error) && (error as Partial<ManagedProviderError>).upstreamStatus) await deps.cooldown.record(error);
          throw error;
        }
        yield* deps.fallback.stream(input, await fallbackAttempt(input, error));
      }
    },
  };
}
