import { defineConfig } from 'vitest/config';

export default defineConfig({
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
