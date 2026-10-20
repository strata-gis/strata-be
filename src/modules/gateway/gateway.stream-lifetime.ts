import { createAppError, type AppError } from '../../core/errors.js';

/** Desktop transfer timeout is 120s of silence. A comment inside that window keeps the socket alive. */
export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
export const SSE_KEEPALIVE = ': keepalive\n\n';
/**
 * Cloud Run's default request deadline is 300s. Stop the upstream earlier so a hung
 * OpenRouter call can be recorded instead of being killed with the instance.
 */
export const UPSTREAM_STREAM_TIMEOUT_MS = 240_000;
export const CLIENT_DISCONNECT_REASON = 'client_disconnected';

export function upstreamSignal(client: AbortSignal, timeoutMs = UPSTREAM_STREAM_TIMEOUT_MS): AbortSignal {
  return AbortSignal.any([client, AbortSignal.timeout(timeoutMs)]);
}

/** A client that leaves before any token or tool call must not be billed as a success. */
export function clientClosedWithoutOutput(clientGone: boolean, producedOutput: boolean): boolean {
  return clientGone && !producedOutput;
}

function isTimeoutReason(reason: unknown): boolean {
  return typeof reason === 'object' && reason !== null && (reason as { name?: string }).name === 'TimeoutError';
}

export function upstreamAbortError(signal: AbortSignal | undefined, partialOutput: boolean): AppError | undefined {
  if (!signal?.aborted) return undefined;
  const timeout = isTimeoutReason(signal.reason);
  const error = createAppError({
    code: timeout ? 'upstream_timeout' : 'client_disconnected',
    statusCode: timeout ? 504 : 499,
    message: timeout
      ? 'The managed AI provider did not finish before the request deadline.'
      : 'The client closed the stream before the model produced a response.',
  });
  if (partialOutput) Object.assign(error, { partialOutput: true });
  return error;
}

/**
 * Writes an SSE comment while the upstream is silent. Token writes call `touch` so a busy
 * stream does not also emit comments.
 */
export function startSseHeartbeat(options: {
  intervalMs: number;
  write: (chunk: string) => void;
  shouldWrite: () => boolean;
}): { stop: () => void; touch: () => void } {
  let lastByteAt = Date.now();
  const timer = setInterval(() => {
    if (!options.shouldWrite()) return;
    if (Date.now() - lastByteAt < options.intervalMs) return;
    options.write(SSE_KEEPALIVE);
    lastByteAt = Date.now();
  }, options.intervalMs);
  timer.unref?.();
  return {
    stop: () => clearInterval(timer),
    touch: () => {
      lastByteAt = Date.now();
    },
  };
}
