import { Worker } from 'bullmq';
import { createConfig } from './core/config.js';
import { createPrisma } from './core/prisma.js';
import {
  createQueues,
  createRedisConnection,
  scheduleRepeatables,
  type BillingWebhookJob,
} from './core/queue.js';
import { createCreditsRepository } from './modules/credits/credits.repository.js';
import { createCreditsService } from './modules/credits/credits.service.js';
import { createCreditsGrantRunner } from './modules/credits/credits-grant.js';
import { createBillingRepository } from './modules/billing/billing.repository.js';
import { createBillingEventProcessor } from './modules/billing/billing.webhook.js';

/**
 * BullMQ worker entry point. Builds its own prisma/redis/services (functional DI — it can't share
 * the HTTP app instance) and runs the repeatable `credits-grant` job. `billing-webhooks` (B1 Stripe)
 * and `index-embedding` (B4) processors are added here as they land.
 */
async function main(): Promise<void> {
  const config = createConfig();
  const prisma = createPrisma(config.DATABASE_URL);
  const redis = createRedisConnection(config.REDIS_URL);
  const workerConnection = createRedisConnection(config.REDIS_URL);
  const queues = createQueues(redis);
  await scheduleRepeatables(queues);

  const creditsRepo = createCreditsRepository(prisma);
  const creditsService = createCreditsService({ repo: creditsRepo, prisma });
  const runCreditsGrant = createCreditsGrantRunner({ repo: creditsRepo, creditsService });
  const processBillingEvent = createBillingEventProcessor({
    repo: createBillingRepository(prisma),
    creditsService,
  });

  const creditsGrantWorker = new Worker('credits-grant', async () => runCreditsGrant(), {
    connection: workerConnection,
  });
  creditsGrantWorker.on('failed', (_job, err) => {
    process.stderr.write(`[worker] credits-grant failed: ${err.message}\n`);
  });
  creditsGrantWorker.on('completed', (_job, result) => {
    process.stdout.write(`[worker] credits-grant ok: ${JSON.stringify(result)}\n`);
  });

  const billingWorker = new Worker<BillingWebhookJob>(
    'billing-webhooks',
    async (job) => processBillingEvent(job.data),
    { connection: workerConnection },
  );
  billingWorker.on('failed', (_job, err) => {
    process.stderr.write(`[worker] billing-webhooks failed: ${err.message}\n`);
  });

  process.stdout.write(`[worker] ready (NODE_ENV=${config.NODE_ENV}); queues: credits-grant, billing-webhooks\n`);

  const shutdown = async (): Promise<void> => {
    await creditsGrantWorker.close();
    await billingWorker.close();
    await queues.creditsGrant.close();
    await queues.billingWebhooks.close();
    await prisma.$disconnect();
    redis.disconnect();
    workerConnection.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
