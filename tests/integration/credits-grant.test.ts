import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import { createCreditsGrantRunner, currentPeriod } from '../../src/modules/credits/credits-grant.js';

/**
 * The repeatable monthly grant must be idempotent per period: running it twice grants the FREE/PRO
 * monthly credits exactly once (ledger ref + MonthlyGrant unique guard).
 */
let prisma: Database;
let runCreditsGrant: ReturnType<typeof createCreditsGrantRunner>;

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  const repo = createCreditsRepository(prisma);
  const creditsService = createCreditsService({ repo, prisma });
  runCreditsGrant = createCreditsGrantRunner({ repo, creditsService });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users CASCADE');
});

afterAll(async () => {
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

    const first = await runCreditsGrant();
    expect(first.granted).toBeGreaterThanOrEqual(1);
    const afterFirst = await prisma.creditBalance.findUnique({ where: { accountId } });
    expect(afterFirst?.available).toBe(expected);

    // A MonthlyGrant row records the period.
    const grantRow = await prisma.monthlyGrant.findUnique({
      where: { accountId_period: { accountId, period: currentPeriod() } },
    });
    expect(grantRow?.amount).toBe(expected);

    // Re-running the same period must not double-credit.
    const second = await runCreditsGrant();
    const afterSecond = await prisma.creditBalance.findUnique({ where: { accountId } });
    expect(afterSecond?.available).toBe(expected);
    // The just-created account is no longer granted on the second run.
    expect(second.granted).toBe(0);
  });
});
