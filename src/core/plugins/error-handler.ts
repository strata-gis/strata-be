import { providerErrorFields } from '../../modules/gateway/gateway.provider-errors.js';
import type { FastifyError, FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { isAppError } from '../errors.js';

/**
 * Central error handler. Maps domain AppErrors and Fastify validation errors to the shared
 * envelope; logs only unexpected 5xx (never request bodies — privacy). Also installs a JSON
 * not-found handler so 404s share the same contract.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (isAppError(error)) {
      if (request.routeOptions.url === '/ai/messages') {
        request.log.warn({
          requestId: request.id,
          code: error.code,
          statusCode: error.statusCode,
          phase: 'gateway_request_rejected',
          revision: process.env.K_REVISION ?? 'local',
        }, 'Managed chat request rejected');
      }
      if (error.retryAfter !== undefined) reply.header('Retry-After', error.retryAfter);
      return reply.code(error.statusCode).send({
        ...providerErrorFields(error, request.id),
        error: error.code,
        message: error.message,
        statusCode: error.statusCode,
        ...(error.details !== undefined ? { details: error.details } : {}),
      });
    }

    if (error instanceof Stripe.errors.StripeError) {
      request.log.warn({ err: error, stripeCode: error.code }, 'Stripe API error');
      return reply.code(400).send({
        error: 'checkout_failed',
        message: 'Impossibile avviare il pagamento. Riprova tra poco.',
        statusCode: 400,
      });
    }

    const fastifyError = error as FastifyError;

    if (fastifyError.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({
        error: 'payload_too_large',
        message: 'Request payload exceeds the 8 MiB limit',
        statusCode: 413,
      });
    }

    if (fastifyError.validation) {
      return reply.code(400).send({
        error: 'validation_error',
        message: fastifyError.message,
        statusCode: 400,
      });
    }

    const status = fastifyError.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({
        error: fastifyError.code ?? 'request_error',
        message: fastifyError.message,
        statusCode: status,
      });
    }

    request.log.error({ err: error }, 'Unhandled error');
    return reply.code(500).send({
      error: 'internal_error',
      message: 'Internal server error',
      statusCode: 500,
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: 'not_found',
      message: `Route ${request.method} ${request.url} not found`,
      statusCode: 404,
    });
  });
}
