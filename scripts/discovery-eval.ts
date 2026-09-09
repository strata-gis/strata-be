import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { evaluationRuntime, type Json } from './discovery-eval/runtime.js';
import { evaluateScenario, type Scenario } from './discovery-eval/scenario.js';
import { assessCases } from './discovery-eval/assessment.js';
import { verifyEvaluationReferences, referenceRecall } from './discovery-eval/references.js';

const output = process.argv[2];
if (!output) throw new Error('Usage: node --import tsx scripts/discovery-eval.ts /absolute/ssd/output');
const runtime = await evaluationRuntime(output);
const cities = process.env.DISCOVERY_EVAL_HOLDOUT === 'true' ? [['Bologna', '037006'], ['Torino', '001272']] : [['Milano', '015146'], ['Roma', '058091']];
const references = await verifyEvaluationReferences(cities.map((c) => c[0]!));
await writeFile(join(output, 'independent-references.json'), JSON.stringify(references, null, 2));
const cases: Json[] = [];
const report = { kind: 'live-backend-integration', syntheticAccount: true, staging: false,
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  startedAt: new Date().toISOString(), node: process.version,
  gdal: execFileSync('ogrinfo', ['--version'], { encoding: 'utf8' }).trim(),
  fallbackLive: runtime.fallbackLive, llmCalls: 0, infrastructure: { database: 'PostgreSQL 17 dedicated test database',
    transport: 'HTTP loopback', tasks: 'local adapter through real internal HTTP handlers', storage: 'filesystem streams on SSD' },
  references, cases, accounting: {}, assessment: assessCases(cases) };
try {
  await writeFile(join(output, 'registry.json'), JSON.stringify(await runtime.repo.inventory(), null, 2));
  for (const [city, administrativeCode] of cities) {
    for (const profile of ['public_green_trees', 'nbs_urban_climate'] as const) {
      for (const cache of ['cold', 'warm'] as const) {
        if (cache === 'cold') await runtime.repo.coldCatalog();
        const scenario = { city, administrativeCode, profile, cache } as Scenario;
        const evaluated = await evaluateScenario(runtime, scenario, output);
        const candidates = (evaluated.plan as Json | undefined)?.candidates;
        evaluated.referenceRecall = referenceRecall(references, scenario, Array.isArray(candidates) ? candidates : []);
        cases.push(evaluated);
        report.accounting = await runtime.repo.accounting(runtime.account.accountId);
        report.assessment = assessCases(cases);
        await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      }
    }
  }
} finally { await runtime.close(); }
if (report.assessment.completedSearchExperiments !== cases.length) process.exitCode = 1;
console.log('EVALUATION', JSON.stringify({ status: 'finished', output, assessment: report.assessment }));
