import { badRequest, insufficientCredits, notFound } from '../../core/errors.js';
import type { Database } from '../../core/prisma.js';
import type { Tier } from '../../generated/prisma/index.js';
import { balanceStatus, SIGNUP_STARTER_CREDITS, type BalanceStatus } from './credit-economics.js';
import type { CreditsRepository } from './credits.repository.js';

export interface CreditsServiceDeps {
  repo: CreditsRepository;
  prisma: Database;
  purchaseUrl: string;
}

export interface CreditRef {
  refType?: string | null;
  refId?: string | null;
}

export interface GrantInput {
  accountId: string;
  amount: number;
  reason: string;
  refType?: string | null;
  refId?: string | null;
}

/**
 * Credits business logic. `CreditBalance` is the authoritative spendable balance; the append-only
 * `CreditLedger` is the audit log (HOLD/RELEASE are zero-amount memos, only GRANT/DEBIT/REFUND move
 * the balance, so `available + held == Σ ledger.amount`). Oversell-safety and idempotency come from
 * guarded conditional updates inside interactive transactions — no Serializable retries needed.
 */
export function createCreditsService(deps: CreditsServiceDeps) {
  const { repo, prisma, purchaseUrl } = deps;

  async function resolveAccount(userId: string): Promise<{ id: string; tier: Tier }> {
    const account = await repo.findAccountIdByUserId(userId);
    if (!account) {
      throw notFound('Account not found', 'account_not_found');
    }
    return account;
  }

  async function resolveAccountId(userId: string): Promise<string> {
    return (await resolveAccount(userId)).id;
  }

  async function grantCredits(input: GrantInput): Promise<boolean> {
    if (input.amount <= 0) {
      return false;
    }
    try {
      return await prisma.$transaction(async (tx) => {
        if (input.refType && input.refId) {
          const existing = await repo.findGrantByRef(input.accountId, input.refType, input.refId, tx);
          if (existing) {
            return false;
          }
        }
        await repo.grantToBalance(input.accountId, input.amount, tx);
        await repo.createLedgerEntry(
          {
            accountId: input.accountId,
            type: 'GRANT',
            amount: input.amount,
            reason: input.reason,
            refType: input.refType,
            refId: input.refId,
          },
          tx,
        );
        return true;
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        return false;
      }
      throw error;
    }
  }

  return {
    resolveAccountId,

    async getBalance(userId: string): Promise<{
      available: number;
      held: number;
      tier: Tier;
      monthlyCredits: number;
      status: BalanceStatus;
      warnThreshold: number;
    }> {
      const account = await resolveAccount(userId);
      const [balance, plan, lastGrant] = await Promise.all([
        repo.findBalance(account.id),
        repo.findPlanByTier(account.tier),
        repo.findLastGrantAmount(account.id),
      ]);
      const available = balance?.available ?? 0;
      const { status, warnThreshold } = balanceStatus(available, lastGrant?.amount ?? null);
      return {
        available,
        held: balance?.held ?? 0,
        tier: account.tier,
        monthlyCredits: plan?.monthlyCredits ?? 0,
        status,
        warnThreshold,
      };
    },

    async getLedger(userId: string, opts: { cursor?: string; limit: number }) {
      const accountId = await resolveAccountId(userId);
      const rows = await repo.findLedgerPage(accountId, opts);
      const hasMore = rows.length > opts.limit;
      const items = (hasMore ? rows.slice(0, opts.limit) : rows).map((r) => ({
        id: r.id,
        type: r.type,
        amount: r.amount,
        reason: r.reason,
        refType: r.refType,
        refId: r.refId,
        createdAt: r.createdAt.toISOString(),
      }));
      const last = items[items.length - 1];
      return { items, nextCursor: hasMore && last ? last.id : null };
    },

    /** Reserve credits before an LLM call. Throws 402 when insufficient. Returns the hold id. */
    async hold(accountId: string, amount: number, ref: CreditRef = {}): Promise<string> {
      if (amount <= 0) {
        throw badRequest('Hold amount must be positive', 'invalid_amount');
      }
      return prisma.$transaction(async (tx) => {
        const reserved = await repo.reserveAvailable(accountId, amount, tx);
        if (reserved.count === 0) {
          const balance = await repo.findBalance(accountId, tx);
          throw insufficientCredits(purchaseUrl, { availableCredits: balance?.available ?? 0, requiredCredits: amount });
        }
        const hold = await repo.createHold({ accountId, amount, refType: ref.refType, refId: ref.refId }, tx);
        await repo.createLedgerEntry(
          { accountId, type: 'HOLD', amount: 0, reason: 'hold', refType: ref.refType, refId: ref.refId },
          tx,
        );
        return hold.id;
      });
    },

    /** Charge actual consumption against an open hold and refund the unused reservation. Idempotent. */
    async settle(holdId: string, actualCredits: number): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const hold = await repo.findHold(holdId, tx);
        if (!hold || hold.status !== 'OPEN') {
          return;
        }
        const transitioned = await repo.transitionHold(holdId, 'SETTLED', actualCredits, tx);
        if (transitioned.count === 0) {
          return; // lost the race — already settled/released
        }
        const requestedCharge = Math.max(0, Math.ceil(actualCredits));
        const charged = Math.min(hold.amount, requestedCharge);
        if (requestedCharge > hold.amount) {
          // This must be unreachable for gateway calls: the hold is calculated from a conservative
          // upper bound. Keep balance accounting safe while exposing an operationally actionable
          // immutable ledger signal if an upstream/provider contract ever violates that invariant.
          process.emitWarning(
            `Credit hold overage: hold=${hold.id} reserved=${hold.amount} requested=${requestedCharge}`,
            { code: 'CREDIT_HOLD_OVERAGE' },
          );
        }
        await repo.adjustBalance(hold.accountId, hold.amount - charged, -hold.amount, tx);
        await repo.createLedgerEntry(
          {
            accountId: hold.accountId,
            type: 'DEBIT',
            amount: -charged,
            reason: requestedCharge > hold.amount ? 'settle_overage_unreconciled' : 'settle',
            refType: hold.refType,
            refId: hold.refId,
          },
          tx,
        );
      });
    },

    /** Release an open hold (abort/error path). Idempotent. */
    async release(holdId: string): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const hold = await repo.findHold(holdId, tx);
        if (!hold || hold.status !== 'OPEN') {
          return;
        }
        const transitioned = await repo.transitionHold(holdId, 'RELEASED', null, tx);
        if (transitioned.count === 0) {
          return;
        }
        await repo.adjustBalance(hold.accountId, hold.amount, -hold.amount, tx);
        await repo.createLedgerEntry(
          {
            accountId: hold.accountId,
            type: 'RELEASE',
            amount: 0,
            reason: 'release',
            refType: hold.refType,
            refId: hold.refId,
          },
          tx,
        );
      });
    },

    /** Credit an account. Idempotent on (refType, refId) when both are provided. Returns whether it granted. */
    grant: grantCredits,

    /**
     * One-off free starter credits at signup, idempotent per account (refId=accountId). Safe to call
     * from every account-creation path; a second call is a no-op. Never throws — a failed starter
     * grant must not block registration (it can be retried on next signup path hit).
     */
    async grantSignupStarter(accountId: string): Promise<boolean> {
      try {
        return await grantCredits({
          accountId,
          amount: SIGNUP_STARTER_CREDITS,
          reason: 'signup_starter',
          refType: 'signup_starter',
          refId: accountId,
        });
      } catch {
        return false;
      }
    },

    /** Fit the response ceiling to spendable credits, keeping a useful minimum response. */
    async affordableOutputTokens(accountId: string, modelId: string, inputTokens: number, requested: number): Promise<number> {
      const [price, balance] = await Promise.all([repo.findModelPrice(modelId), repo.findBalance(accountId)]);
      if (!price) throw badRequest(`Unknown model ${modelId}`, 'unknown_model');
      const remaining = (balance?.available ?? 0) * 1000 - inputTokens * price.creditsPerInput;
      const affordable = price.creditsPerOutput > 0 ? Math.floor(remaining / price.creditsPerOutput) : requested;
      // The atomic hold remains authoritative, including concurrent requests and insufficient input budget.
      return Math.min(requested, Math.max(Math.min(requested, 1024), affordable));
    },

    /** Largest response ceiling whose worst-case cost fits a fixed credit budget (agent jobs). */
    async outputTokensWithinBudget(modelId: string, inputTokens: number, requested: number, budgetCredits: number): Promise<number> {
      const price = await repo.findModelPrice(modelId);
      if (!price) throw badRequest(`Unknown model ${modelId}`, 'unknown_model');
      const remaining = budgetCredits * 1000 - inputTokens * price.creditsPerInput;
      if (price.creditsPerOutput <= 0) return remaining >= 0 ? requested : 0;
      return Math.max(0, Math.min(requested, Math.floor(remaining / price.creditsPerOutput)));
    },

    /** Token→credit conversion via the seeded ModelPrice catalog (credits per 1000 tokens, ceil). */
    async quoteCredits(modelId: string, inputTokens: number, outputTokens: number): Promise<number> {
      const price = await repo.findModelPrice(modelId);
      if (!price) {
        throw badRequest(`Unknown model ${modelId}`, 'unknown_model');
      }
      const credits =
        (inputTokens * price.creditsPerInput + outputTokens * price.creditsPerOutput) / 1000;
      return Math.ceil(credits);
    },
  };
}

export type CreditsService = ReturnType<typeof createCreditsService>;
