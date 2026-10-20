import type { Database } from '../../core/prisma.js';

export function createProviderCooldownRepository(prisma: Database) {
  return {
    remaining(key: string) {
      // Use the database clock so instances with different clocks agree on the deadline.
      return prisma.$queryRaw<Array<{ seconds: number; limitSource: string | null; reason: string | null }>>`
        SELECT CEIL(EXTRACT(EPOCH FROM ("until" - CURRENT_TIMESTAMP)))::int AS seconds,
               "limitSource", "reason"
        FROM "managed_provider_cooldowns" WHERE "key" = ${key} AND "until" > CURRENT_TIMESTAMP`;
    },
    async defer(key: string, seconds: number, limitSource?: string, reason?: string) {
      // A late failure from another instance must never shorten an existing wait.
      await prisma.$executeRaw`
        INSERT INTO "managed_provider_cooldowns" ("key", "until", "limitSource", "reason", "updatedAt")
        VALUES (${key}, CURRENT_TIMESTAMP + ${seconds} * INTERVAL '1 second', ${limitSource ?? null}, ${reason ?? null}, CURRENT_TIMESTAMP)
        ON CONFLICT ("key") DO UPDATE SET
          "until" = GREATEST("managed_provider_cooldowns"."until", EXCLUDED."until"),
          "limitSource" = EXCLUDED."limitSource", "reason" = EXCLUDED."reason", "updatedAt" = CURRENT_TIMESTAMP`;
    },
    async clearFunding(key: string) {
      await prisma.$executeRaw`
        DELETE FROM "managed_provider_cooldowns"
        WHERE "key" = ${key} AND "reason" = 'provider_funding_required'`;
    },
  };
}
export type ProviderCooldownRepository = ReturnType<typeof createProviderCooldownRepository>;
