import { serviceUnavailable } from '../../core/errors.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import { createDiscoveryHarness } from './discovery.harness.js';
export function createDiscoveryWorker(deps: DiscoveryDeps, execute?: (runId: string, stepId: string, token: string) => Promise<void>) {
  const search = createDiscoveryHarness(deps);
  return async ({ stepId }: { stepId: string }) => {
    const step = await deps.repo.findStep(stepId);
    if (!step || ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(step.status)) return;
    if (step.kind === 'execute' && !execute) throw serviceUnavailable('Acquisition worker not enabled', 'discovery_worker_unavailable');
    const token = await deps.repo.claimStep(stepId);
    if (!token) return;
    const heartbeat = setInterval(() => { void deps.repo.renewStep(stepId, token).catch(() => undefined); }, 20_000);
    try {
      if (step.kind === 'search' && step.planId) await search(step.planId, stepId, token);
      else if (step.kind === 'execute' && step.runId) await execute!(step.runId, stepId, token);
      else throw new Error('Unsupported discovery step');
      await deps.repo.finishStep(stepId, token, { completed: true });
    } finally { clearInterval(heartbeat); }
  };
}
