import type { FastifyRequest } from 'fastify';
import type { AppConfig } from './config.js';
import { unauthorized } from './errors.js';

/** preHandler for /internal/tasks/* handlers: Cloud Tasks (and the local adapter) send the shared secret. */
export function requireTaskAuth(config: AppConfig) {
  return async (request: FastifyRequest): Promise<void> => {
    const secret = request.headers['x-strata-task-secret'];
    if (secret !== config.TASK_HANDLER_SECRET) {
      throw unauthorized('Invalid task authentication', 'invalid_task_auth');
    }
  };
}
