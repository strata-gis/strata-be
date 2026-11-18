import { createHash } from 'node:crypto';
import { createAppError } from '../../core/errors.js';
import type { ProviderCooldownRepository } from './gateway.cooldown.repository.js';
import type { ManagedProviderError } from './gateway.provider-errors.js';

const FUNDING_COOLDOWN_SECONDS = 15 * 60;
export const PROVIDER_FUNDING_REASON = 'provider_funding_required';

/** Key rotation starts an independent budget scope. Never persist or log the credential. */
export function managedProviderKey(apiKey: string, provider = 'openrouter'): string {
  return createHash('sha256').update(`${provider}:${apiKey}`).digest('hex');
}

export function createProviderCooldownService(deps: {
  repository: ProviderCooldownRepository;
  apiKey: string;
  enableAvailabilityCooldown?: boolean;
  alert: (fields: Record<string, unknown>, message: string) => void;
}) {
  const key = managedProviderKey(deps.apiKey);
  return {
    async check() {
      if (!deps.apiKey) return;
      const [state] = await deps.repository.remaining(key);
      if (!state) return;
      const funding = state.reason === PROVIDER_FUNDING_REASON;
      throw Object.assign(createAppError({
        code: funding ? 'managed_provider_funding_required' : 'managed_provider_busy', statusCode: 503,
        message: funding
          ? 'The managed AI provider account requires operator attention. This is unrelated to your Strata credits.'
          : 'The managed AI provider is cooling down. Your Strata credits are unchanged.',
      }), {
        recoverable: !funding, retryAfter: state.seconds, limitSource: state.limitSource, reason: state.reason,
      });
    },
    async record(error: unknown) {
      const err = error as Partial<ManagedProviderError>;
      if (!err.code?.startsWith('managed_provider_')) return;
      deps.alert({ event: 'managed_provider_blocked', code: err.code, upstreamStatus: err.upstreamStatus,
        limitSource: err.limitSource, reason: err.reason, retryAfter: err.retryAfter }, 'Managed AI provider unavailable');
      if (!deps.apiKey) return;
      if (err.code === 'managed_provider_funding_required') {
        await deps.repository.defer(key, FUNDING_COOLDOWN_SECONDS, err.limitSource ?? 'openrouter_credits', PROVIDER_FUNDING_REASON);
      } else if (err.code === 'managed_provider_busy') {
        await deps.repository.defer(key, err.retryAfter ?? 120, err.limitSource, err.reason);
      } else if (deps.enableAvailabilityCooldown && err.rejectedBeforeGeneration
        && (err.upstreamStatus === 429 || (err.upstreamStatus ?? 0) >= 500)) {
        await deps.repository.defer(key, Math.max(5, Math.min(err.retryAfter ?? 30, 300)), 'openrouter', 'upstream_unavailable');
      }
    },
  };
}
export type ProviderCooldownService = ReturnType<typeof createProviderCooldownService>;
