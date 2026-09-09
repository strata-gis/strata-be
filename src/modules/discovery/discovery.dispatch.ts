import type { DiscoveryDeps } from './discovery.dependencies.js';
export function createDiscoveryDispatcher(deps: DiscoveryDeps) {
  return async () => {
    for (const dispatch of await deps.repo.pendingDispatches()) {
      if (!['QUEUED', 'RUNNING'].includes(dispatch.step.status)) continue;
      try {
        await deps.taskQueue.enqueue({ kind: 'discovery-step', payload: { stepId: dispatch.stepId },
          taskId: `discovery-step-${dispatch.stepId}-${dispatch.generation}` });
        await deps.repo.markDispatched(dispatch.id, dispatch.generation);
      } catch (error) { await deps.repo.markDispatched(dispatch.id, dispatch.generation, String(error)); }
    }
  };
}
