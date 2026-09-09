// Explicitly configured staging run: search only; acquisition still requires the desktop preview.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
const base = process.env.DISCOVERY_SMOKE_BASE_URL;
const token = process.env.DISCOVERY_SMOKE_TOKEN;
const credits = Number(process.env.DISCOVERY_SMOKE_MAX_CREDITS);
if (!base || !token || !Number.isInteger(credits) || credits < 1 || credits > 20) throw new Error('Configure staging base URL, token and explicit search cap (1–20 credits)');
const output = process.env.DISCOVERY_SMOKE_OUTPUT ?? 'discovery-staging-report.json';
const report = { kind: 'live-staging', startedAt: new Date().toISOString(), profiles: [], qgisImport: 'pending-manual-preview' };
async function call(path, body) {
  const response = await fetch(new URL(path, base), { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(body ? { 'idempotency-key': randomUUID() } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${result.error ?? 'staging request failed'}`);
  return result;
}
try {
  for (const profile of ['public_green_trees', 'nbs_urban_climate']) {
    const start = Date.now();
    const resolved = await call('/v1/tools/discovery-resolve', { intent: 'Fonti per il verde urbano a Milano', comune: 'Milano', workflow: 'verde_urbano', profile });
    if (resolved.status !== 'ready') throw new Error(`Area/profile unresolved: ${profile}`);
    let plan = await call('/v1/discovery/plans', { brief: resolved.brief, maxCredits: credits });
    const deadline = start + 31 * 60_000;
    while (['QUEUED', 'RUNNING'].includes(plan.status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      plan = await call(`/v1/discovery/plans/${plan.id}`);
    }
    report.profiles.push({ profile, planId: plan.id, planVersion: plan.version, status: plan.status,
      elapsedMs: Date.now() - start, coverage: plan.coverage, budget: plan.budget,
      candidates: plan.candidates.map((c) => ({ id: c.id, title: c.title, publisher: c.sourceName, url: c.distribution.url,
        requirements: c.requirements, checks: c.checks, modes: c.modes })), relevanceReview: 'pending-human-review' });
    if (['QUEUED', 'RUNNING', 'FAILED', 'CANCELLED'].includes(plan.status)) throw new Error(`Staging research did not finish successfully: ${plan.status}`);
  }
} finally { await writeFile(output, JSON.stringify(report, null, 2) + '\n'); }
console.log(`Staging search report: ${output}. Complete acquisition/import in the desktop preview.`);
