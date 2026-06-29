import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';

/**
 * Global rate limiting backed by Redis. Sensitive routes (login/register) attach a tighter
 * per-route override via `config.rateLimit`. The error body matches the shared envelope.
 */
export async function registerRateLimit(app: FastifyInstance, redis: Redis): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    redis,
    nameSpace: 'strata-rl:',
    errorResponseBuilder: (_request, context) => ({
      error: 'rate_limited',
      message: `Rate limit exceeded, retry in ${Math.ceil(context.ttl / 1000)}s`,
      statusCode: 429,
    }),
  });
}
