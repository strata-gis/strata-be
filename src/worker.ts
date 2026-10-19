import { createConfig } from './core/config.js';
import { createTaskQueue } from './core/tasks.js';

/**
 * Cloud Tasks bootstrap entry point. Runtime work is handled by HTTP endpoints under
 * `/internal/tasks/*`; this command schedules idempotent recurring seed tasks such as
 * the monthly credits grant and the OpenRouter pricing sync. It is safe to run repeatedly
 * during deploys. The actual daily/quarterly cadence for `pricing-sync` is driven by a Cloud
 * Scheduler job configured at the infra level (outside this repo), which re-enqueues this task.
 */
async function main(): Promise<void> {
  const config = createConfig();
  const taskQueue = createTaskQueue(config);
  await taskQueue.enqueue({
    kind: 'credits-grant',
    payload: {},
    taskId: 'credits-grant-bootstrap',
  });
  await taskQueue.enqueue({
    kind: 'pricing-sync',
    payload: {},
    taskId: `pricing-sync-${new Date().toISOString().slice(0, 10)}`,
  });
  await taskQueue.enqueue({
    kind: 'chat-retention',
    payload: {},
    taskId: 'chat-retention-bootstrap',
  });
  await taskQueue.enqueue({ kind: 'provider-health', payload: {},
    taskId: `provider-health-${Math.floor(Date.now() / 300_000)}` });
  await taskQueue.enqueue({ kind: 'discovery-reconcile', payload: {},
    taskId: `discovery-reconcile-${Math.floor(Date.now() / 60_000)}` });
  await taskQueue.enqueue({ kind: 'projects-reconcile', payload: {},
    taskId: `projects-reconcile-${Math.floor(Date.now() / 60_000)}` });
  if (config.AGENT_JOBS_ENABLED) {
    await taskQueue.enqueue({ kind: 'agent-jobs-reconcile', payload: {},
      taskId: `agent-jobs-reconcile-${Math.floor(Date.now() / 60_000)}` });
  }
  process.stdout.write(`[tasks] bootstrap ok (driver=${config.TASK_QUEUE_DRIVER})\n`);
}

void main();
