/**
 * Domain errors as factory functions + type guards (no `class X extends Error`).
 * createAppError builds a real Error instance (via Object.assign) so it flows through Fastify's
 * error pipeline cleanly, while isAppError lets callers branch without `instanceof`.
 */
export interface AppError extends Error {
  readonly isAppError: true;
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;
  readonly recoverable?: boolean;
  readonly retryAfter?: number;
}

export interface AppErrorArgs {
  code: string;
  statusCode: number;
  message: string;
  details?: unknown;
}

export function createAppError(args: AppErrorArgs): AppError {
  const error = new Error(args.message) as AppError;
  return Object.assign(error, {
    isAppError: true as const,
    code: args.code,
    statusCode: args.statusCode,
    details: args.details,
    name: 'AppError',
  });
}

export function isAppError(error: unknown): error is AppError {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { isAppError?: unknown }).isAppError === true
  );
}

export const badRequest = (message = 'Bad request', code = 'bad_request', details?: unknown): AppError =>
  createAppError({ code, statusCode: 400, message, details });

export const unauthorized = (message = 'Unauthorized', code = 'unauthorized'): AppError =>
  createAppError({ code, statusCode: 401, message });

export const forbidden = (message = 'Forbidden', code = 'forbidden'): AppError =>
  createAppError({ code, statusCode: 403, message });

export const paymentRequired = (
  message = 'Payment required',
  code = 'payment_required',
  details?: unknown,
): AppError => createAppError({ code, statusCode: 402, message, details });

export const insufficientCredits = (purchaseUrl: string, budget?: { availableCredits: number; requiredCredits: number }): AppError =>
  paymentRequired(
    budget
      ? `Insufficient credits for this request: ${budget.availableCredits} available, ${budget.requiredCredits} required for the reservation. Reduce the response limit or add credits at ${purchaseUrl}.`
      : `Insufficient credits for this request. Add credits at ${purchaseUrl}.`,
    'insufficient_credits',
    { purchaseUrl, ...budget },
  );

export const notFound = (message = 'Not found', code = 'not_found'): AppError =>
  createAppError({ code, statusCode: 404, message });

export const conflict = (message = 'Conflict', code = 'conflict'): AppError =>
  createAppError({ code, statusCode: 409, message });

export const payloadTooLarge = (message = 'Payload too large', code = 'payload_too_large'): AppError =>
  createAppError({ code, statusCode: 413, message });

export const unprocessable = (message = 'Unprocessable content', code = 'unprocessable_content'): AppError =>
  createAppError({ code, statusCode: 422, message });

export const tooManyRequests = (message = 'Too many requests', code = 'rate_limited'): AppError =>
  createAppError({ code, statusCode: 429, message });

export const badGateway = (message = 'Upstream request failed', code = 'bad_gateway'): AppError =>
  createAppError({ code, statusCode: 502, message });

export const serviceUnavailable = (message = 'Service temporarily unavailable', code = 'service_unavailable'): AppError =>
  createAppError({ code, statusCode: 503, message });
