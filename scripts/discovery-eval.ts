import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { evaluationRuntime, type Json } from './discovery-eval/runtime.js';
import { evaluateScenario, type Scenario } from './discovery-eval/scenario.js';
import { assessCases } from './discovery-eval/assessment.js';

const output = process.argv[2];
if (!output) throw new Error('Usage: node --import tsx scripts/discovery-eval.ts /absolute/ssd/output');
const runtime = await evaluationRuntime(output);
const cases: Json[] = [];
const report = { kind: 'live-backend-integration', syntheticAccount: true, staging: false,
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  startedAt: new Date().toISOString(), node: process.version,
  gdal: execFileSync('ogrinfo', ['--version'], { encoding: 'utf8' }).trim(),
  fallbackLive: runtime.fallbackLive, llmCalls: 0, infrastructure: { database: 'PostgreSQL 17 dedicated test database',
    transport: 'HTTP loopback', tasks: 'local adapter through real internal HTTP handlers', storage: 'filesystem streams on SSD' },
  cases, accounting: {}, assessment: assessCases(cases) };
try {
  await writeFile(join(output, 'registry.json'), JSON.stringify(await runtime.repo.inventory(), null, 2));
  for (const [city, administrativeCode] of [['Milano', '015146'], ['Roma', '058091']]) {
    for (const profile of ['public_green_trees', 'nbs_urban_climate'] as const) {
      for (const cache of ['cold', 'warm'] as const) {
        if (cache === 'cold') await runtime.repo.coldCatalog();
        const scenario = { city, administrativeCode, profile, cache } as Scenario;
        cases.push(await evaluateScenario(runtime, scenario, output));
        report.accounting = await runtime.repo.accounting(runtime.account.accountId);
        report.assessment = assessCases(cases);
        await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      }
    }
  }
} finally { await runtime.close(); }
if (report.assessment.completedSearchExperiments !== cases.length) process.exitCode = 1;
console.log('EVALUATION', JSON.stringify({ status: 'finished', output, assessment: report.assessment }));
