import { createConfig } from './core/config.js';
import { createPrisma } from './core/prisma.js';
import { createChromaClient } from './modules/index/chroma.client.js';
import { createChromaVectorStore } from './modules/index/chroma-vector-store.js';
import { createLegacyBackfill } from './modules/index/index.backfill.js';
import { createIndexRepository } from './modules/index/index.repository.js';

async function main(): Promise<void> {
  const config = createConfig();
  const prisma = createPrisma(config.DATABASE_URL);
  try {
    const run = createLegacyBackfill({
      repo: createIndexRepository(prisma),
      chromaStore: createChromaVectorStore(createChromaClient(config)),
    });
    const result = await run({ dryRun: process.argv.includes('--dry-run') });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
