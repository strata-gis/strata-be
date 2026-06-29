import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { Type } from 'typebox';
import type { Redis } from 'ioredis';
import type { Database } from './prisma.js';

export interface HealthDeps {
  prisma: Database;
  redis: Redis;
}

const LivenessResponse = Type.Object({ status: Type.Literal('ok') });
const ReadinessResponse = Type.Object({
  status: Type.Union([Type.Literal('ready'), Type.Literal('degraded')]),
  checks: Type.Object({ database: Type.Boolean(), redis: Type.Boolean() }),
});

/**
 * Liveness (`/health`) is a cheap process check. Readiness (`/health/ready`) verifies the DB and
 * Redis are reachable and returns 503 when degraded — suitable for load-balancer probes.
 */
export function createHealthRoutes(deps: HealthDeps): FastifyPluginAsync {
  return async (app: FastifyInstance) => {
    app.get('/health', { schema: { tags: ['health'], response: { 200: LivenessResponse } } }, async () => ({
      status: 'ok' as const,
    }));

    app.get(
      '/health/ready',
      { schema: { tags: ['health'], response: { 200: ReadinessResponse, 503: ReadinessResponse } } },
      async (_request, reply) => {
        const checks = { database: false, redis: false };
        try {
          await deps.prisma.$queryRaw`SELECT 1`;
          checks.database = true;
        } catch {
          checks.database = false;
        }
        try {
          checks.redis = (await deps.redis.ping()) === 'PONG';
        } catch {
          checks.redis = false;
        }
        const ready = checks.database && checks.redis;
        return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'degraded', checks });
      },
    );
  };
}
