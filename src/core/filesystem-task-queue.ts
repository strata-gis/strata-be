import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, rename, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { taskPath, type EnqueueTaskInput, type TaskQueue } from './tasks.js';

interface StoredTask { input: EnqueueTaskInput; due: number; attempts: number; completed?: number }

/** Single-process queue on a persistent volume. Delivery is at least once; handlers must be idempotent. */
export function createFilesystemTaskQueue(config: AppConfig): TaskQueue & { drain(app: FastifyInstance): Promise<void> } {
  const root = config.TASK_QUEUE_PATH;
  let running = false;
  async function replace(path: string, value: StoredTask) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
  }
  return {
    async enqueue(input) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const id = createHash('sha256').update(input.taskId ?? randomUUID()).digest('hex');
      const path = join(root, `${id}.json`);
      // An exclusive reservation prevents concurrent enqueues with the same taskId.
      const temporary = `${path}.${randomUUID()}.tmp`;
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(JSON.stringify({ input, due: input.scheduleAt?.getTime() ?? Date.now(), attempts: 0 }));
        await file.sync();
      } finally { await file.close(); }
      try {
        const { link } = await import('node:fs/promises');
        await link(temporary, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      } finally { await unlink(temporary); }
    },
    async drain(app) {
      if (running) return;
      running = true;
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        for (const name of await readdir(root)) {
          if (!name.endsWith('.json')) continue;
          const path = join(root, name);
          const task = JSON.parse(await readFile(path, 'utf8')) as StoredTask;
          if (task.completed) {
            if (Date.now() - task.completed > 86400_000) await unlink(path);
            continue;
          }
          if (task.due > Date.now()) continue;
          try {
            const result = await app.inject({ method: 'POST', url: taskPath(task.input.kind),
              headers: { 'content-type': 'application/json', 'x-strata-task-secret': config.TASK_HANDLER_SECRET },
              payload: task.input.payload });
            if (result.statusCode >= 300) throw new Error(`Task returned HTTP ${result.statusCode}`);
            task.completed = Date.now();
          } catch (error) {
            task.attempts += 1;
            task.due = Date.now() + Math.min(3600_000, 1000 * 2 ** Math.min(task.attempts, 12));
            app.log.error({ kind: task.input.kind, attempts: task.attempts }, 'Persistent task will retry');
          }
          await replace(path, task);
        }
      } finally { running = false; }
    },
  };
}
