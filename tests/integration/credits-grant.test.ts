import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';
import { currentPeriod } from '../../src/modules/credits/credits-grant.js';

/**
 * The repeatable monthly grant must be idempotent per period: running it twice grants the FREE/PRO
 * monthly credits exactly once (ledger ref + MonthlyGrant unique guard).
 */
let app: FastifyInstance;
let prisma: Database;
let taskQueue: LocalTaskQueue;

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  taskQueue = createLocalTaskQueue(config);
  app = await createApp({ config, prisma, taskQueue });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('credits-grant job', () => {
  it('grants the FREE monthly credits exactly once per period', async () => {
    const user = await prisma.user.create({
      data: { email: 'grant-free@example.com', account: { create: {} } },
      include: { account: true },
    });
    const accountId = user.account!.id;
    const freePlan = await prisma.plan.findUnique({ where: { tier: 'FREE' } });
    const expected = freePlan!.monthlyCredits;

    await taskQueue.enqueue({ kind: 'credits-grant', payload: {} });
    expect(taskQueue.pendingCount()).toBe(1);
    await taskQueue.drain(app);
    const afterFirst = await prisma.creditBalance.findUnique({ where: { accountId } });
    expect(afterFirst?.available).toBe(expected);

    // A MonthlyGrant row records the period.
    const grantRow = await prisma.monthlyGrant.findUnique({
      where: { accountId_period: { accountId, period: currentPeriod() } },
    });
    expect(grantRow?.amount).toBe(expected);

    // Re-running the same period must not double-credit.
    await taskQueue.enqueue({ kind: 'credits-grant', payload: {} });
    await taskQueue.drain(app);
    const afterSecond = await prisma.creditBalance.findUnique({ where: { accountId } });
    expect(afterSecond?.available).toBe(expected);
  });

  it('does not grant PRO accounts — their monthly credits come only from the Stripe invoice.paid webhook', async () => {
    const user = await prisma.user.create({
      data: { email: 'grant-pro@example.com', account: { create: { tier: 'PRO' } } },
      include: { account: true },
    });
    const accountId = user.account!.id;

    await taskQueue.enqueue({ kind: 'credits-grant', payload: {} });
    await taskQueue.drain(app);

    const balance = await prisma.creditBalance.findUnique({ where: { accountId } });
    expect(balance).toBeNull();
    const grantRow = await prisma.monthlyGrant.findUnique({
      where: { accountId_period: { accountId, period: currentPeriod() } },
    });
    expect(grantRow).toBeNull();
  });
});
