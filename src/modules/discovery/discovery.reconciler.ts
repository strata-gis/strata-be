import type { DiscoveryDeps } from './discovery.dependencies.js';
import { cleanupRunObjects } from './discovery.acquisition-results.js';
export function createDiscoveryReconciler(deps: DiscoveryDeps, dispatch: () => Promise<void>) {
  return async () => {
    for (const step of await deps.repo.recoverySteps()) {
      const parent = step.plan ?? step.run;
      if (!parent || (step.leaseUntil && step.leaseUntil > new Date())) continue;
      const expired = parent.deadline && parent.deadline <= new Date();
      const terminalStep = ['FAILED', 'CANCELLED', 'SUCCEEDED', 'PARTIAL'].includes(step.status);
      if (parent.cancelRequested || expired || step.attempts >= 3 || terminalStep) {
        const stopped = await deps.repo.stopExpiredStep(step.id, parent.cancelRequested);
        if (!stopped.count) continue;
        const error = parent.cancelRequested ? undefined : 'Worker attempts or deadline exhausted';
        if (step.planId) await deps.repo.finishPlan(step.planId, step.plan!.coverage, error);
        if (step.runId) {
          await deps.repo.publishSelectedRun(step.runId, { status: parent.cancelRequested ? 'CANCELLED' : 'FAILED',
            metadata: step.run!.metadata, error });
          await cleanupRunObjects(deps, step.runId, false);
        }
      } else if (step.status === 'RUNNING' || (step.dispatch?.sentAt && step.dispatch.sentAt.getTime() < Date.now() - 120_000)) {
        await deps.repo.redispatchExpiredStep(step.id);
      }
    }
    if (deps.storage.delete) for (const item of await deps.repo.expiredObjects()) {
      await deps.storage.delete(item.path);
      await deps.repo.markObjectDeleted(item.path);
    }
    await dispatch();
  };
}
