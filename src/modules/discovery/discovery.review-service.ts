import { object } from '../datahub/connectors/catalog.types.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import type { UserContext } from '../auth/auth.types.js';
import { requestIdentity } from '../../core/idempotency.js';
import { existingRequest } from './discovery.idempotency.js';
import { notFound } from '../../core/errors.js';
import type { ReviewInput } from './discovery.reviews.repository.js';
export function createDiscoveryReviewService(deps: DiscoveryDeps) {
  return async (user: UserContext, kind: 'plans' | 'runs', id: string, input: ReviewInput, key: unknown) => {
    const identity = requestIdentity(user.id, key, 'review', { kind, id, ...input });
    const view = async (reviewId: string) => {
      const row = await deps.repo.findReview(reviewId, user.id);
      if (!row) throw notFound('Review not found');
      const decision = object(row.decision);
      return { id: row.id, planId: row.planId, planVersion: Number(decision.planVersion), decision, createdAt: row.createdAt.toISOString() };
    };
    const previous = await existingRequest(deps.repo, identity);
    if (previous) return view(previous);
    try { const review = await deps.repo.createReview(identity, user, kind, id, input); return view(review.id); }
    catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const existing = await existingRequest(deps.repo, identity);
      if (!existing) throw error;
      return view(existing);
    }
  };
}
