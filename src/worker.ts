import { createConfig } from './core/config.js';
import { createQueues, createRedisConnection } from './core/queue.js';

/**
 * BullMQ worker entry point. B0 only establishes the Redis connection and queue registry —
 * processors for `billing-webhooks` (B1) and `index-embedding` (B4) are added as they land.
 */
async function main(): Promise<void> {
  const config = createConfig();
  const redis = createRedisConnection(config.REDIS_URL);
  createQueues(redis);

  process.stdout.write(`[worker] ready (NODE_ENV=${config.NODE_ENV}); no active queues in B0\n`);

  const shutdown = (): void => {
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
