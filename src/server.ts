import { createApp } from './app.js';
import { createConfig } from './core/config.js';
import { createPrisma } from './core/prisma.js';
import { createTaskQueue } from './core/tasks.js';
import { startLocalTaskRunner } from './core/local-task-runner.js';

async function main(): Promise<void> {
  const config = createConfig();
  const prisma = createPrisma(config.DATABASE_URL);
  const taskQueue = createTaskQueue(config);
  const app = await createApp({ config, prisma, taskQueue });
  const stopLocalTasks = startLocalTaskRunner(app, config, taskQueue);

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down');
    stopLocalTasks();
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // Last-resort net: on Cloud Run a single unhandled error (e.g. a client resetting an SSE
  // connection) would otherwise kill the instance and drop every in-flight request. Log and
  // keep serving — handlers own their own cleanup; SIGTERM still drives graceful shutdown.
  process.on('uncaughtException', (error) => app.log.error({ err: error }, 'uncaughtException'));
  process.on('unhandledRejection', (reason) => app.log.error({ err: reason }, 'unhandledRejection'));

  try {
    await app.listen({ port: config.PORT, host: '0.0.0.0' });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

void main();
