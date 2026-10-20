import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

/**
 * In-memory model of the credits boundary (single account 'acc1'). Mirrors the guarded primitives:
 * reserveAvailable only succeeds when funds suffice; transitionHold only acts on OPEN holds. The
 * fake `$transaction` just runs the callback — atomicity itself is covered by the integration test.
 */
function makeHarness(initial = { available: 0, held: 0 }) {
  const balance = { ...initial };
  const holds = new Map<string, any>();
  const ledger: any[] = [];
  let seq = 0;

  const repo = {
    async findAccountIdByUserId(userId: string) {
      return userId === 'u1' ? { id: 'acc1', tier: 'FREE' as const } : null;
    },
    async findPlanByTier(tier: string) {
      return tier === 'FREE' ? { monthlyCredits: 100_000 } : null;
    },
    async findBalance() {
      return { ...balance };
    },
    async reserveAvailable(_acc: string, amount: number) {
      if (balance.available >= amount) {
        balance.available -= amount;
        balance.held += amount;
        return { count: 1 };
      }
      return { count: 0 };
    },
    async adjustBalance(_acc: string, availableDelta: number, heldDelta: number) {
      balance.available += availableDelta;
      balance.held += heldDelta;
      return null;
    },
    async grantToBalance(_acc: string, amount: number) {
      balance.available += amount;
      return null;
    },
    async createHold(input: any) {
      const hold = { id: `hold_${++seq}`, status: 'OPEN', ...input };
      holds.set(hold.id, hold);
      return hold;
    },
    async findHold(id: string) {
      const h = holds.get(id);
      return h ? { ...h } : null;
    },
    async transitionHold(id: string, target: string, settledTokens: number | null) {
      const h = holds.get(id);
      if (!h || h.status !== 'OPEN') return { count: 0 };
      h.status = target;
      h.settledTokens = settledTokens;
      return { count: 1 };
    },
    async createLedgerEntry(input: any) {
      ledger.push(input);
      return input;
    },
    async findGrantByRef(_acc: string, refType: string, refId: string) {
      return ledger.find((e) => e.type === 'GRANT' && e.refType === refType && e.refId === refId) ?? null;
    },
    async findModelPrice(modelId: string) {
      return modelId === 'managed-plan'
        ? { modelId, creditsPerInput: 3, creditsPerOutput: 15 }
        : null;
    },
  };

  const prisma = { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(undefined) };
  const service = createCreditsService({
    repo: repo as never,
    prisma: prisma as never,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  const ledgerSum = () => ledger.reduce((s, e) => s + e.amount, 0);
  return { service, balance, ledger, ledgerSum };
}

describe('credits.service', () => {
  it('hold → settle charges actual and refunds the rest; ledger reconciles', async () => {
    const { service, balance, ledgerSum } = makeHarness({ available: 100, held: 0 });
    const holdId = await service.hold('acc1', 30, { refType: 'chat_request', refId: 'r1' });
    expect(balance).toEqual({ available: 70, held: 30 });

    await service.settle(holdId, 20);
    expect(balance).toEqual({ available: 80, held: 0 });
    // available + held == Σ ledger.amount (GRANT/DEBIT/REFUND; HOLD/RELEASE are zero memos)
    expect(balance.available + balance.held).toBe(100 + ledgerSum());
  });

  it('settle never charges beyond the original hold', async () => {
    const { service, balance, ledgerSum } = makeHarness({ available: 100, held: 0 });
    const holdId = await service.hold('acc1', 30, { refType: 'chat_request', refId: 'r2' });

    await service.settle(holdId, 45);
    expect(balance).toEqual({ available: 70, held: 0 });
    expect(balance.available + balance.held).toBe(100 + ledgerSum());
  });

  it('hold → release restores the balance and charges nothing', async () => {
    const { service, balance } = makeHarness({ available: 50, held: 0 });
    const holdId = await service.hold('acc1', 40);
    expect(balance).toEqual({ available: 10, held: 40 });
    await service.release(holdId);
    expect(balance).toEqual({ available: 50, held: 0 });
  });

  it('double settle is a no-op (idempotent)', async () => {
    const { service, balance } = makeHarness({ available: 100, held: 0 });
    const holdId = await service.hold('acc1', 30);
    await service.settle(holdId, 20);
    const after = { ...balance };
    await service.settle(holdId, 999);
    expect(balance).toEqual(after);
  });

  it('rejects an insufficient hold with 402', async () => {
    const { service } = makeHarness({ available: 10, held: 0 });
    await expect(service.hold('acc1', 50)).rejects.toSatisfy(
      (e: unknown) =>
        isAppError(e) &&
        e.statusCode === 402 &&
        e.code === 'insufficient_credits' &&
        e.message.includes(TEST_PURCHASE_URL) &&
        (e.details as { purchaseUrl?: string }).purchaseUrl === TEST_PURCHASE_URL,
    );
  });

  it('grant is idempotent on (refType, refId)', async () => {
    const { service, balance } = makeHarness({ available: 0, held: 0 });
    const first = await service.grant({ accountId: 'acc1', amount: 100, reason: 'g', refType: 'stripe_invoice', refId: 'in_1' });
    const second = await service.grant({ accountId: 'acc1', amount: 100, reason: 'g', refType: 'stripe_invoice', refId: 'in_1' });
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(balance.available).toBe(100);
  });

  it('quoteCredits converts tokens with ceil', async () => {
    const { service } = makeHarness();
    // 1500 in * 3/1000 + 500 out * 15/1000 = 4.5 + 7.5 = 12
    expect(await service.quoteCredits('managed-plan', 1500, 500)).toBe(12);
  });
});

describe('credit response budget', () => {
  it('fits a large requested response to spendable balance without counting held credits', async () => {
    const { service } = makeHarness({ available: 100, held: 500 });
    const tokens = await service.affordableOutputTokens('acc1', 'managed-plan', 1500, 32768);
    expect(tokens).toBe(6366);
    expect(await service.quoteCredits('managed-plan', 1500, tokens)).toBe(100);
  });
  it('preserves a smaller requested limit and a fully affordable response', async () => {
    const { service } = makeHarness({ available: 1000, held: 0 });
    expect(await service.affordableOutputTokens('acc1', 'managed-plan', 1000, 100)).toBe(100);
    expect(await service.affordableOutputTokens('acc1', 'managed-plan', 1000, 32768)).toBe(32768);
  });
  it('rejects insufficient minimum budget with accurate amounts and no accounting changes', async () => {
    const { service, balance, ledger } = makeHarness({ available: 10, held: 0 });
    const tokens = await service.affordableOutputTokens('acc1', 'managed-plan', 1000, 32768);
    expect(tokens).toBe(1024);
    const quote = await service.quoteCredits('managed-plan', 1000, tokens);
    await expect(service.hold('acc1', quote)).rejects.toMatchObject({ statusCode: 402,
      details: { availableCredits: 10, requiredCredits: 19, purchaseUrl: TEST_PURCHASE_URL } });
    expect(balance).toEqual({ available: 10, held: 0 });
    expect(ledger).toHaveLength(0);
  });
});

describe('credits budget fitting for agent jobs', () => {
  it('returns the largest response that fits the remaining budget', async () => {
    const service = createCreditsService({
      repo: { findModelPrice: async () => ({ creditsPerInput: 1, creditsPerOutput: 4 }) } as never,
      prisma: {} as never,
      purchaseUrl: TEST_PURCHASE_URL,
    } as never);
    // 5 credits = 5000 milli-credits; input 1000 tokens × 1 = 1000; (5000-1000)/4 = 1000 output tokens.
    await expect(service.outputTokensWithinBudget('m', 1000, 4096, 5)).resolves.toBe(1000);
    await expect(service.outputTokensWithinBudget('m', 1000, 256, 5)).resolves.toBe(256);
    await expect(service.outputTokensWithinBudget('m', 9000, 256, 5)).resolves.toBe(0);
  });
});
