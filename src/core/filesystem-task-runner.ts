import type { FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import type { TaskQueue, TaskKind } from './tasks.js';

export function startFilesystemTaskRunner(app: FastifyInstance, config: AppConfig, queue: TaskQueue): () => void {
  const durable = queue as TaskQueue & { drain(app: FastifyInstance): Promise<void> };
  let busy = false;
  const schedules: Array<[TaskKind, number]> = [
    ['provider-health', 300_000], ['credits-grant', 86400_000],
    ...(config.AGENT_JOBS_ENABLED ? [['agent-jobs-reconcile', 60_000] as [TaskKind, number]] : []),
  ];
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      for (const [kind, interval] of schedules) {
        await queue.enqueue({ kind, payload: {}, taskId: `scheduled-${kind}-${Math.floor(Date.now() / interval)}` });
      }
      await durable.drain(app);
    })().catch(() => app.log.error('Persistent task runner failed')).finally(() => { busy = false; });
  }, Math.max(config.LOCAL_TASK_DRAIN_MS, 1000));
  return () => clearInterval(timer);
}
