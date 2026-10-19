import { conflict } from '../../core/errors.js';
import type { RequestIdentity } from '../../core/idempotency.js';
import type { createDiscoveryRequestsRepository } from './discovery.requests.repository.js';

export async function existingRequest(repo: ReturnType<typeof createDiscoveryRequestsRepository>, identity: RequestIdentity) {
  const previous = await repo.findRequest(identity.userId, identity.key);
  if (previous && previous.payloadHash !== identity.payloadHash) throw conflict('Idempotency key already used with another payload', 'idempotency_conflict');
  return previous?.resourceId;
}
