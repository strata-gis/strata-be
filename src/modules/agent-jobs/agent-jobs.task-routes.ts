import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppConfig } from '../../core/config.js';
import { requireTaskAuth } from '../../core/task-auth.js';

const TaskOk = Type.Object({ ok: Type.Boolean() });

/** Cloud Tasks targets. Both always answer 200: failures are recorded on the job, never retried blindly. */
export function createAgentJobsTaskRoutes(deps: {
  config: AppConfig;
  processRun(task: { jobId: string }): Promise<void>;
  reconcile(): Promise<void>;
}): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const taskAuth = requireTaskAuth(deps.config);
    app.post('/agent-job-run', { preHandler: taskAuth, config: { rateLimit: false }, schema: {
      tags: ['internal'], summary: 'Run one dispatch generation of an agent job',
      body: Type.Object({ jobId: Type.String({ minLength: 1 }) }), response: { 200: TaskOk } } },
    async (request) => {
      await deps.processRun(request.body).catch((error) => request.log.error({ err: error, jobId: request.body.jobId }, 'agent job run failed'));
      return { ok: true };
    });
    app.post('/agent-jobs-reconcile', { preHandler: taskAuth, config: { rateLimit: false }, schema: {
      tags: ['internal'], summary: 'Recover, expire and dispatch agent jobs', body: Type.Object({}), response: { 200: TaskOk } } },
    async (request) => {
      await deps.reconcile().catch((error) => request.log.error({ err: error }, 'agent jobs reconcile failed'));
      return { ok: true };
    });
  };
}
