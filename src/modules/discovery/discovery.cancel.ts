import { notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
export function createDiscoveryCancellation(deps: DiscoveryDeps, reconcile: () => Promise<void>) {
  return async (user: UserContext, kind: 'plan' | 'run', id: string) => {
    const owned = kind === 'plan' ? await deps.repo.findPlanForUser(id, user.id) : await deps.repo.findRunForUser(id, user.id);
    if (!owned) throw notFound('Discovery resource not found', 'discovery_not_found');
    await deps.repo.requestCancel(kind, id, user.id);
    await reconcile();
    const current = kind === 'plan' ? await deps.repo.findPlanForUser(id, user.id) : await deps.repo.findRunForUser(id, user.id);
    return { id, cancelRequested: current!.cancelRequested, status: current!.status };
  };
}
