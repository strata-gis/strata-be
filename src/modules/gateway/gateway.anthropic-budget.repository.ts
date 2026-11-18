import type { Database } from '../../core/prisma.js';

export function createAnthropicBudgetRepository(db: Database) {
  return {
    async reserve(input: { requestId: string; model: string; reason: string; bookedMicros: number }, dailyLimitMicros: number, monthlyLimitMicros: number) {
      return db.$transaction(async (tx) => {
        // Share one lock across backend instances. Query the total after taking the lock so
        // concurrent reservations see each other's committed changes at READ COMMITTED.
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(28591, 51401)`;
        const [{ day, month }] = await tx.$queryRaw<[{ day: Date; month: Date }]>`
          SELECT now_utc::date AS day, date_trunc('month', now_utc)::date AS month
          FROM (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now_utc) AS clock`;
        const { _sum } = await tx.managedAnthropicSpend.aggregate({ where: { day }, _sum: { bookedMicros: true } });
        if ((_sum.bookedMicros ?? 0) + input.bookedMicros > dailyLimitMicros) return false;
        const monthly = await tx.managedAnthropicSpend.aggregate({
          where: { day: { gte: month, lte: day } }, _sum: { bookedMicros: true },
        });
        if ((monthly._sum.bookedMicros ?? 0) + input.bookedMicros > monthlyLimitMicros) return false;
        await tx.managedAnthropicSpend.create({ data: { ...input, day } });
        return true;
      });
    },
    async identify(requestId: string, providerRequestId: string) {
      await db.managedAnthropicSpend.updateMany({ where: { requestId, settledAt: null }, data: { providerRequestId } });
    },
    async settle(requestId: string, bookedMicros: number) {
      await db.managedAnthropicSpend.updateMany({
        where: { requestId, settledAt: null }, data: { bookedMicros, settledAt: new Date() },
      });
    },
  };
}
export type AnthropicBudgetRepository = ReturnType<typeof createAnthropicBudgetRepository>;
