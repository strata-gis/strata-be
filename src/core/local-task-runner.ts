import { startFilesystemTaskRunner } from './filesystem-task-runner.js';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import type { LocalTaskQueue, TaskQueue } from './tasks.js';

const RECONCILE_EVERY_MS = 60_000;

function isLocalQueue(queue: TaskQueue): queue is LocalTaskQueue {
  return typeof (queue as Partial<LocalTaskQueue>).drain === 'function';
}

/**
 * Development only (`LOCAL_TASK_DRAIN_MS > 0`): the local adapter just stores tasks, so under
 * `npm run dev` nothing async would ever run. Drains it on a timer and schedules the agent-jobs
 * reconciler like Cloud Scheduler does in production.
 */
export function startLocalTaskRunner(app: FastifyInstance, config: AppConfig, queue: TaskQueue): () => void {
  if (config.TASK_QUEUE_DRIVER === 'filesystem') return config.LOCAL_TASK_DRAIN_MS > 0
    ? startFilesystemTaskRunner(app, config, queue) : () => undefined;
  if (config.LOCAL_TASK_DRAIN_MS <= 0 || !isLocalQueue(queue)) return () => undefined;
  let draining = false;
  const drain = setInterval(() => {
    if (draining || queue.pendingCount() === 0) return;
    draining = true;
    void queue.drain(app).catch((error) => app.log.error({ err: error }, 'local task drain failed')).finally(() => { draining = false; });
  }, config.LOCAL_TASK_DRAIN_MS);
  const reconcile = config.AGENT_JOBS_ENABLED
    ? setInterval(() => { void queue.enqueue({ kind: 'agent-jobs-reconcile', payload: {} }); }, RECONCILE_EVERY_MS)
    : undefined;
  return () => { clearInterval(drain); if (reconcile) clearInterval(reconcile); };
}
