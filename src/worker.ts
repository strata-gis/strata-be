import { createConfig } from './core/config.js';
import { createTaskQueue } from './core/tasks.js';

/**
 * Cloud Tasks bootstrap entry point. Runtime work is handled by HTTP endpoints under
 * `/internal/tasks/*`; this command schedules idempotent recurring seed tasks such as
 * the monthly credits grant. It is safe to run repeatedly during deploys.
 */
async function main(): Promise<void> {
  const config = createConfig();
  const taskQueue = createTaskQueue(config);
  await taskQueue.enqueue({
    kind: 'credits-grant',
    payload: {},
    taskId: 'credits-grant-bootstrap',
  });
  process.stdout.write(`[tasks] bootstrap ok (driver=${config.TASK_QUEUE_DRIVER})\n`);
}

void main();
