import type { Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

export function evaluationRepository(prisma: Database) {
  return {
    async provision(email: string) {
      const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { account: true } });
      const accountId = user.account!.id;
      await prisma.account.update({ where: { id: accountId }, data: { tier: 'PRO' } });
      await createCreditsService({ repo: createCreditsRepository(prisma), prisma, purchaseUrl: 'https://example.invalid' })
        .grant({ accountId, amount: 1000, reason: 'synthetic-discovery-efficacy' });
      return { userId: user.id, accountId };
    },
    async accounting(accountId: string) {
      const [balance, holds, ledger] = await Promise.all([
        prisma.creditBalance.findUniqueOrThrow({ where: { accountId } }),
        prisma.creditHold.findMany({ where: { accountId }, select: { id: true, status: true, amount: true, settledTokens: true, refId: true } }),
        prisma.creditLedger.findMany({ where: { accountId, type: 'DEBIT' }, select: { amount: true, refId: true, refType: true } }),
      ]);
      return { available: balance.available, held: balance.held, holds, ledger };
    },
    async inventory() {
      return prisma.dataSource.findMany({ where: { enabled: true }, select: { slug: true, territory: true,
        endpoints: { select: { id: true, protocol: true, url: true, healthStatus: true } } } });
    },
    async coldCatalog() {
      await prisma.catalogQuery.deleteMany();
      await prisma.catalogRecord.deleteMany({ where: { dataSource: { slug: { not: 'istat-confini-2026' } } } });
      await prisma.catalogHarvest.deleteMany();
    },
    planSteps(planId: string) {
      return prisma.discoveryStep.findMany({ where: { planId }, select: { key: true, kind: true, status: true,
        attempts: true, error: true, costCredits: true, input: true, output: true } });
    },
  };
}
