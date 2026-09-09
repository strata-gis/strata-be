// Expand migrations keep the old client's conflict target until the backend rollout is complete.
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
const phase = process.argv[2];
if (!['expand', 'contract'].includes(phase) || !process.env.DIRECT_URL) throw new Error('Usage: DIRECT_URL=... node scripts/discovery-migrate.mjs expand|contract');
if (phase === 'contract' && process.env.DISCOVERY_BACKEND_ROLLED_OUT !== 'true') throw new Error('Drain old API and worker revisions before setting DISCOVERY_BACKEND_ROLLED_OUT=true');
const root = await mkdtemp(join(tmpdir(), 'discovery-migrations-'));
try {
  await cp('prisma', join(root, 'prisma'), { recursive: true, filter: (source) => phase === 'contract' || !source.includes('20260908193000_catalog_identity_cutover') });
  const config = join(root, 'prisma.config.ts');
  await writeFile(config, `export default { schema: ${JSON.stringify(join(root, 'prisma/schema.prisma'))}, datasource: { url: process.env.DIRECT_URL }, migrations: { path: ${JSON.stringify(join(root, 'prisma/migrations'))} } };\n`);
  const run = spawnSync(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--config', config], { stdio: 'inherit', env: process.env });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally { await rm(root, { recursive: true, force: true }); }
