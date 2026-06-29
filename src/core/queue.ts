import { Redis } from 'ioredis';

/**
 * Redis connection + BullMQ queue registry.
 * B0 stands up the connection only (used by health checks and rate-limit). Queues such as
 * `billing-webhooks` (B1) and `index-embedding` (B4) are added to the registry as they land.
 */
export function createRedisConnection(url: string): Redis {
  // maxRetriesPerRequest must be null for any connection shared with BullMQ blocking commands.
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
}

export type Queues = Record<string, never>;

export function createQueues(_connection: Redis): Queues {
  return {};
}
