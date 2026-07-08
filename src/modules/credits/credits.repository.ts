import { Prisma } from '../../generated/prisma/index.js';
import type { HoldStatus, LedgerType, Tier } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

/** A full client or an interactive-transaction client — lets the service own the tx boundary. */
type PrismaLike = Database | Prisma.TransactionClient;

export interface LedgerEntryInput {
  accountId: string;
  type: LedgerType;
  amount: number;
  reason: string;
  refType?: string | null;
  refId?: string | null;
}

/**
 * Credits data access. Prisma queries only — the service composes these inside `$transaction`.
 * The oversell-safe primitive is `reserveAvailable`: a conditional updateMany that only decrements
 * when funds are available; Postgres re-evaluates the WHERE under the row lock, so concurrent
 * holds cannot both pass.
 */
export function createCreditsRepository(prisma: Database) {
  return {
    findAccountIdByUserId(userId: string) {
      return prisma.account.findUnique({ where: { userId }, select: { id: true, tier: true } });
    },

    findPlanByTier(tier: Tier) {
      return prisma.plan.findUnique({ where: { tier } });
    },

    findBalance(accountId: string, client: PrismaLike = prisma) {
      return client.creditBalance.findUnique({ where: { accountId } });
    },

    /** Atomic guarded reserve: available→held only if available ≥ amount. Returns affected row count. */
    reserveAvailable(accountId: string, amount: number, client: PrismaLike = prisma) {
      return client.creditBalance.updateMany({
        where: { accountId, available: { gte: amount } },
        data: { available: { decrement: amount }, held: { increment: amount }, version: { increment: 1 } },
      });
    },

    /** Apply signed deltas to available/held (used by settle/release). */
    adjustBalance(accountId: string, availableDelta: number, heldDelta: number, client: PrismaLike = prisma) {
      return client.creditBalance.update({
        where: { accountId },
        data: {
          available: { increment: availableDelta },
          held: { increment: heldDelta },
          version: { increment: 1 },
        },
      });
    },

    /** Credit the account, creating the balance row lazily if absent. */
    grantToBalance(accountId: string, amount: number, client: PrismaLike = prisma) {
      return client.creditBalance.upsert({
        where: { accountId },
        create: { accountId, available: amount },
        update: { available: { increment: amount }, version: { increment: 1 } },
      });
    },

    createHold(
      input: { accountId: string; amount: number; refType?: string | null; refId?: string | null },
      client: PrismaLike = prisma,
    ) {
      return client.creditHold.create({
        data: {
          accountId: input.accountId,
          amount: input.amount,
          refType: input.refType ?? null,
          refId: input.refId ?? null,
        },
      });
    },

    findHold(id: string, client: PrismaLike = prisma) {
      return client.creditHold.findUnique({ where: { id } });
    },

    /** Guarded status transition (OPEN→target) — returns count so callers can detect a no-op. */
    transitionHold(id: string, target: HoldStatus, settledTokens: number | null, client: PrismaLike = prisma) {
      return client.creditHold.updateMany({
        where: { id, status: 'OPEN' },
        data: { status: target, settledTokens },
      });
    },

    createLedgerEntry(input: LedgerEntryInput, client: PrismaLike = prisma) {
      return client.creditLedger.create({
        data: {
          accountId: input.accountId,
          type: input.type,
          amount: input.amount,
          reason: input.reason,
          refType: input.refType ?? null,
          refId: input.refId ?? null,
        },
      });
    },

    findGrantByRef(accountId: string, refType: string, refId: string, client: PrismaLike = prisma) {
      return client.creditLedger.findFirst({
        where: { accountId, type: 'GRANT', refType, refId },
      });
    },

    /** Most recent positive GRANT amount — the reference the low-balance ("80% used") warning is
     * computed against (e.g. bought €20 = 20k credits → warn at 4k left). Null if never granted. */
    findLastGrantAmount(accountId: string, client: PrismaLike = prisma) {
      return client.creditLedger.findFirst({
        where: { accountId, type: 'GRANT', amount: { gt: 0 } },
        orderBy: { createdAt: 'desc' },
        select: { amount: true },
      });
    },

    /** Cursor page over the ledger, newest first. Fetches limit+1 to compute the next cursor. */
    findLedgerPage(accountId: string, opts: { cursor?: string; limit: number }) {
      return prisma.creditLedger.findMany({
        where: { accountId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: opts.limit + 1,
        ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      });
    },

    findModelPrice(modelId: string) {
      return prisma.modelPrice.findFirst({ where: { modelId, active: true } });
    },

    // ── credits-grant job ──
    listPlans() {
      return prisma.plan.findMany();
    },

    listAccountsForGrant(tiers: Tier[]) {
      return prisma.account.findMany({ where: { tier: { in: tiers } }, select: { id: true, tier: true } });
    },

    /** Idempotent per (account, period) — the unique constraint guards against double records. */
    recordMonthlyGrant(accountId: string, period: string, amount: number) {
      return prisma.monthlyGrant.upsert({
        where: { accountId_period: { accountId, period } },
        create: { accountId, period, amount },
        update: {},
      });
    },
  };
}

export type CreditsRepository = ReturnType<typeof createCreditsRepository>;
