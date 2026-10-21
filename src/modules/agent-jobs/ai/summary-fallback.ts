import { isAppError } from '../../../core/errors.js';

/**
 * A model-written summary is optional: when the model call fails for any gateway or provider
 * reason (budget, model not allowed, upstream 4xx/5xx, timeout) the job keeps its deterministic
 * results and uses the template summary instead of failing. Cancellation and bugs still throw.
 * Returns the reason to log, or null when the error must propagate.
 */
export function summaryFallbackReason(error: unknown, signal: AbortSignal): string | null {
  if (signal.aborted) return null;
  if (isAppError(error)) return error.code;
  if (error instanceof Error && error.name === 'TimeoutError') return 'model_timeout';
  return null;
}
