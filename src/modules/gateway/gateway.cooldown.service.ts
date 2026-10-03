import { createHash } from 'node:crypto';
import { createAppError } from '../../core/errors.js';
import type { ProviderCooldownRepository } from './gateway.cooldown.repository.js';
import type { ManagedProviderError } from './gateway.provider-errors.js';

export function createProviderCooldownService(deps: {
  repository: ProviderCooldownRepository;
  apiKey: string;
  alert: (fields: Record<string, unknown>, message: string) => void;
}) {
  // Key rotation starts an independent budget scope. Never persist or log the credential.
  const key = createHash('sha256').update(`openrouter:${deps.apiKey}`).digest('hex');
  return {
    async check() {
      if (!deps.apiKey) return;
      const [state] = await deps.repository.remaining(key);
      if (!state) return;
      throw Object.assign(createAppError({ code: 'managed_provider_busy', statusCode: 503,
        message: 'The managed AI provider is cooling down. Your Strata credits are unchanged.' }), {
        recoverable: true, retryAfter: state.seconds, limitSource: state.limitSource, reason: state.reason,
      });
    },
    async record(error: unknown) {
      const err = error as Partial<ManagedProviderError>;
      if (!err.code?.startsWith('managed_provider_')) return;
      deps.alert({ event: 'managed_provider_blocked', code: err.code, upstreamStatus: err.upstreamStatus,
        limitSource: err.limitSource, reason: err.reason, retryAfter: err.retryAfter }, 'Managed AI provider unavailable');
      if (err.code === 'managed_provider_busy' && deps.apiKey) {
        await deps.repository.defer(key, err.retryAfter ?? 120, err.limitSource, err.reason);
      }
    },
  };
}
export type ProviderCooldownService = ReturnType<typeof createProviderCooldownService>;
