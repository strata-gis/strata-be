import { createAppError, type AppError } from '../../core/errors.js';

export type ManagedProviderError = AppError & {
  status: number;
  upstreamStatus: number;
  retryAfter?: number;
  recoverable: boolean;
  limitSource?: string;
  reason?: string;
  partialOutput?: boolean;
  rejectedBeforeGeneration?: boolean;
};

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - now) / 1000)) : undefined;
}

export function openRouterUpstreamError(status: number, body: string, retryAfterHeader: string | null): ManagedProviderError {
  let message = '';
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; metadata?: Record<string, unknown> } };
    message = parsed.error?.message ?? '';
    metadata = parsed.error?.metadata ?? {};
  } catch { /* Unstructured upstream responses must not leak into the client. */ }
  const limitSource = typeof metadata.limit_source === 'string' ? metadata.limit_source : undefined;
  const reason = typeof metadata.reason === 'string' ? metadata.reason : undefined;
  // Older OpenRouter deployments only supplied this precise message, without metadata.
  const busy = limitSource === 'openrouter_in_flight_budget' || reason === 'in_flight_budget_exhausted'
    || (status === 402 && /current in-flight requests|in_flight_budget_exhausted/iu.test(message + ' ' + (typeof metadata.raw === 'string' ? metadata.raw : '')));
  const funding = status === 402 && !busy;
  const recoverable = busy || status === 429 || status >= 500;
  const retryAfter = parseRetryAfter(retryAfterHeader) ?? (busy ? 120 : undefined);
  const code = busy ? 'managed_provider_busy' : funding ? 'managed_provider_funding_required' : 'managed_provider_error';
  const clientStatus = busy || funding || status === 429 ? 503 : 502;
  return Object.assign(createAppError({
    code, statusCode: clientStatus,
    message: busy
      ? 'The managed AI provider is temporarily busy. Your Strata credits are unchanged; retry after the indicated wait.'
      : funding
        ? 'The managed AI provider account requires operator attention. This is unrelated to your Strata credits.'
        : 'The managed AI provider could not complete the request.',
  }), { status: clientStatus, upstreamStatus: status, recoverable, retryAfter, limitSource, reason });
}

export function providerErrorFields(error: unknown, requestId?: string): Record<string, unknown> {
  const err = error as Partial<ManagedProviderError>;
  return {
    ...(requestId ? { request_id: requestId } : {}),
    ...(typeof err.recoverable === 'boolean' ? { recoverable: err.recoverable && !err.partialOutput } : {}),
    ...(err.retryAfter !== undefined ? { retry_after: err.retryAfter } : {}),
    ...(err.limitSource ? { limit_source: err.limitSource } : {}),
    ...(err.reason ? { reason: err.reason } : {}),
    ...(err.upstreamStatus ? { upstream_status: err.upstreamStatus } : {}),
    ...(err.partialOutput ? { partial_output: true } : {}),
  };
}
