import type { Database } from '../../core/prisma.js';
import type { Prisma } from '../../generated/prisma/index.js';
import { paymentRequired } from '../../core/errors.js';
import { createCreditsRepository } from '../credits/credits.repository.js';

// Uses the same guarded balance / hold / ledger primitives as CreditsService, in the resource transaction.
export function discoveryWallet(prisma: Database) {
  const credits = createCreditsRepository(prisma);
  return {
    async reserve(tx: Prisma.TransactionClient, accountId: string, amount: number, kind: string, id: string) {
      if (amount === 0) return null;
      if (!(await credits.reserveAvailable(accountId, amount, tx)).count) throw paymentRequired('Insufficient discovery budget', 'insufficient_credits');
      const hold = await credits.createHold({ accountId, amount, refType: kind, refId: id }, tx);
      await credits.createLedgerEntry({ accountId, type: 'HOLD', amount: 0, reason: 'hold', refType: kind, refId: id }, tx);
      return hold.id;
    },
    async settle(tx: Prisma.TransactionClient, holdId: string | null, actualCredits: number) {
      if (!holdId) { if (actualCredits) throw new Error('Missing budget reservation'); return; }
      const hold = await credits.findHold(holdId, tx);
      if (!hold || hold.status !== 'OPEN') return;
      if (actualCredits < 0 || actualCredits > hold.amount) throw new Error('Discovery budget exceeded');
      if (!(await credits.transitionHold(holdId, 'SETTLED', actualCredits, tx)).count) return;
      await credits.adjustBalance(hold.accountId, hold.amount - actualCredits, -hold.amount, tx);
      await credits.createLedgerEntry({ accountId: hold.accountId, type: 'DEBIT', amount: -actualCredits,
        reason: 'settle', refType: hold.refType, refId: hold.refId }, tx);
    },
  };
}
