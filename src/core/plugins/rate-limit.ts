import type { FastifyInstance } from 'fastify';
import type { RateLimitRepository } from '../rate-limit.repository.js';

interface RouteRateLimitConfig {
  max?: number;
  timeWindow?: string | number;
}

function parseWindowMs(value: string | number | undefined): number {
  if (typeof value === 'number') {
    return value;
  }
  if (!value) {
    return 60_000;
  }
  const match = value.match(/^(\d+)\s*(second|seconds|minute|minutes)$/i);
  if (!match) {
    return 60_000;
  }
  const amount = Number(match[1]);
  return match[2]!.toLowerCase().startsWith('minute') ? amount * 60_000 : amount * 1000;
}

function routeRateLimitConfig(requestConfig: unknown): RouteRateLimitConfig | false {
  const config = requestConfig as { rateLimit?: RouteRateLimitConfig | false } | undefined;
  if (config?.rateLimit === false) {
    return false;
  }
  return config?.rateLimit ?? { max: 300, timeWindow: '1 minute' };
}

/**
 * Global fixed-window rate limiting backed by Postgres. Sensitive routes can override the limit via
 * `config.rateLimit`; internal routes and webhooks can disable it with `config.rateLimit=false`.
 */
export async function registerRateLimit(app: FastifyInstance, repo: RateLimitRepository): Promise<void> {
  app.addHook('onRequest', async (request, reply) => {
    const routeConfig = routeRateLimitConfig(request.routeOptions.config);
    if (routeConfig === false) {
      return;
    }
    const max = routeConfig.max ?? 300;
    const windowMs = parseWindowMs(routeConfig.timeWindow);
    const routeKey = request.routeOptions.url ?? request.url.split('?')[0] ?? 'unknown';
    const principal = request.headers.authorization ?? request.ip;
    const key = `${routeKey}:${principal}`;
    const result = await repo.hit(key, max, windowMs);
    if (!result.allowed) {
      return reply.code(429).send({
        error: 'rate_limited',
        message: `Rate limit exceeded, retry in ${result.retryAfterSeconds}s`,
        statusCode: 429,
      });
    }
  });
}
