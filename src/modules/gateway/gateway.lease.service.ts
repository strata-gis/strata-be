import { createAppError } from '../../core/errors.js';
import { managedProviderKey } from './gateway.cooldown.service.js';
import type { ProviderLeaseRepository } from './gateway.lease.repository.js';

const OPUS_MODEL = 'anthropic/claude-opus-4.7';
const OPUS_SLOTS = 2;
const OTHER_SLOTS = 8;
const LEASE_TTL_SECONDS = 180;
const LEASE_RETRY_AFTER_SECONDS = 15;

export function createProviderLeaseService(deps: {
  repository: ProviderLeaseRepository;
  apiKey: string;
}) {
  const key = managedProviderKey(deps.apiKey);
  return {
    async acquire(model: string, requestId: string): Promise<void> {
      if (!deps.apiKey) return;
      const opus = model === OPUS_MODEL;
      const acquired = await deps.repository.acquire(
        key, requestId, opus ? 'opus' : 'other', opus ? OPUS_SLOTS : OTHER_SLOTS, LEASE_TTL_SECONDS,
      );
      if (acquired) return;
      throw Object.assign(createAppError({
        code: 'managed_provider_busy', statusCode: 503,
        message: 'The managed AI provider is temporarily busy. Your Strata credits are unchanged; retry after the indicated wait.',
      }), {
        recoverable: true, retryAfter: LEASE_RETRY_AFTER_SECONDS,
        limitSource: 'openrouter_in_flight_budget', reason: 'in_flight_budget_exhausted',
      });
    },
    async release(requestId: string): Promise<void> {
      if (!deps.apiKey) return;
      await deps.repository.release(requestId);
    },
  };
}
export type ProviderLeaseService = ReturnType<typeof createProviderLeaseService>;
