import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { Type } from 'typebox';
import type { AppConfig } from './config.js';
import type { Database } from './prisma.js';
import type { ChromaClient } from 'chromadb';
import { checkChroma } from '../modules/index/chroma.client.js';

export interface HealthDeps {
  prisma: Database;
  config: AppConfig;
  chromaClient: ChromaClient;
}

const LivenessResponse = Type.Object({ status: Type.Literal('ok') });
const ReadinessResponse = Type.Object({
  status: Type.Union([Type.Literal('ready'), Type.Literal('degraded')]),
  checks: Type.Object({ database: Type.Boolean(), taskQueue: Type.Boolean(), chroma: Type.Boolean() }),
});

/**
 * Liveness (`/health`) is a cheap process check. Readiness (`/health/ready`) verifies the DB and
 * task queue configuration — suitable for load-balancer probes.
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
        const checks = { database: false, taskQueue: false, chroma: deps.config.INDEX_VECTOR_STORE !== 'chroma' };
        try {
          await deps.prisma.$queryRaw`SELECT 1`;
          checks.database = true;
        } catch {
          checks.database = false;
        }
        checks.taskQueue =
          deps.config.TASK_QUEUE_DRIVER === 'local-test' || deps.config.TASK_QUEUE_DRIVER === 'filesystem' ||
          (deps.config.GCP_PROJECT_ID.trim().length > 0 &&
            deps.config.CLOUD_TASKS_QUEUE_NAME.trim().length > 0 &&
            deps.config.CLOUD_TASKS_HANDLER_BASE_URL.trim().length > 0);
        if (deps.config.INDEX_VECTOR_STORE === 'chroma') checks.chroma = await checkChroma(deps.chromaClient);
        const ready = checks.database && checks.taskQueue && checks.chroma;
        return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'degraded', checks });
      },
    );
  };
}
