import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/index.js';

/**
 * Prisma 7 client over the @prisma/adapter-pg driver adapter.
 * - Runtime connects via the pooled DATABASE_URL (Supabase pgbouncer :6543 in production).
 * - Migrations use DIRECT_URL and are configured in prisma.config.ts, not here.
 * The client is created once in app wiring and injected into repositories (functional DI).
 */
export type Database = PrismaClient;

export function createPrisma(connectionString: string): Database {
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}

let singleton: Database | undefined;

/** Convenience singleton for non-DI call sites. App wiring prefers explicit createPrisma + inject. */
export function getPrisma(connectionString: string): Database {
  if (!singleton) {
    singleton = createPrisma(connectionString);
  }
  return singleton;
}
