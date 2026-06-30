import { defineConfig } from 'prisma/config';

// Prisma 7 configuration. Connection URLs live here (not in schema.prisma).
// Migrations (`prisma migrate dev|deploy`) use the DIRECT connection — for Supabase that is the
// non-pooled :5432 URL (DIRECT_URL); never the :6543 pgbouncer pooler.
// Env is injected per-target by the npm scripts via dotenv-cli (.env / .env.test / .env.production).
// A local fallback keeps `prisma generate` working without an env file.
const directUrl =
  process.env.DIRECT_URL ?? 'postgresql://postgres:postgres@localhost:35432/strata';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: directUrl,
  },
  migrations: {
    // Seeds the tier catalog + model pricing after migrations (also runnable via `npm run db:seed`).
    seed: 'tsx prisma/seed.ts',
  },
});
