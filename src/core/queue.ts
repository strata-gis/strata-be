import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

/**
 * Redis connection + BullMQ queue registry.
 * `credits-grant` (B1, repeatable monthly grant) is live; `billing-webhooks` (B1 Stripe) and
 * `index-embedding` (B4) are added to the registry as they land.
 */
export function createRedisConnection(url: string): Redis {
  // maxRetriesPerRequest must be null for any connection shared with BullMQ blocking commands.
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
}

/** Repeatable credits-grant fires with no payload; the processor derives the period itself. */
export type CreditsGrantJob = Record<string, never>;

/** A verified Stripe event, enqueued by the webhook route and processed async by the worker. */
export interface BillingWebhookJob {
  eventId: string;
  type: string;
  object: unknown;
}

export interface Queues {
  creditsGrant: Queue<CreditsGrantJob>;
  billingWebhooks: Queue<BillingWebhookJob>;
}

export function createQueues(connection: Redis): Queues {
  return {
    creditsGrant: new Queue<CreditsGrantJob>('credits-grant', { connection }),
    billingWebhooks: new Queue<BillingWebhookJob>('billing-webhooks', { connection }),
  };
}

/** Registers repeatable schedulers. Idempotent — safe to call on every worker boot. */
export async function scheduleRepeatables(queues: Queues): Promise<void> {
  // Daily at 03:00; per-period idempotency (ledger ref + MonthlyGrant) makes re-runs harmless and
  // lets a missed day still catch up the current month's grant.
  await queues.creditsGrant.upsertJobScheduler(
    'credits-grant-monthly',
    { pattern: '0 3 * * *' },
    { name: 'credits-grant' },
  );
}
