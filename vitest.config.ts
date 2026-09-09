import { defineConfig } from 'vitest/config';

export default defineConfig({
  cacheDir: process.env.VITE_CACHE_DIR ?? 'node_modules/.vite',
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Native addons (@node-rs/argon2) and the Prisma wasm client are more reliable under forks.
    pool: 'forks',
    // Integration tests share the strata_test database — never run their files in parallel.
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
