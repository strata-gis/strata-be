import type { Database } from '../../core/prisma.js';

export function createProviderLeaseRepository(prisma: Database) {
  return {
    /** Returns true when this request received a slot. Expired rows for the key are removed first. */
    async acquire(key: string, requestId: string, modelClass: string, limit: number, ttlSeconds: number): Promise<boolean> {
      const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`;
        await tx.$executeRaw`DELETE FROM "managed_provider_leases" WHERE "key" = ${key} AND "expiresAt" <= CURRENT_TIMESTAMP`;
        return tx.$queryRaw<Array<{ requestId: string }>>`
          INSERT INTO "managed_provider_leases" ("key", "requestId", "modelClass", "expiresAt", "createdAt", "updatedAt")
          SELECT ${key}, ${requestId}, ${modelClass}, CURRENT_TIMESTAMP + ${ttlSeconds} * INTERVAL '1 second', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          WHERE (
            SELECT COUNT(*) FROM "managed_provider_leases"
            WHERE "key" = ${key} AND "modelClass" = ${modelClass} AND "expiresAt" > CURRENT_TIMESTAMP
          ) < ${limit}
          RETURNING "requestId"`;
      });
      return rows.length > 0;
    },
    async release(requestId: string): Promise<void> {
      await prisma.$executeRaw`DELETE FROM "managed_provider_leases" WHERE "requestId" = ${requestId}`;
    },
  };
}
export type ProviderLeaseRepository = ReturnType<typeof createProviderLeaseRepository>;
