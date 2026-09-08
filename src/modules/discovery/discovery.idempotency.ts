import { createHash } from 'node:crypto';
import { badRequest, conflict } from '../../core/errors.js';
import type { createDiscoveryRequestsRepository } from './discovery.requests.repository.js';
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function requestIdentity(userId: string, key: unknown, kind: string, payload: unknown) {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,128}$/u.test(key)) throw badRequest('Idempotency-Key is required (1–128 printable characters)', 'idempotency_key_required');
  return { userId, key, kind, payloadHash: createHash('sha256').update(canonical({ kind, payload })).digest('hex') };
}
export async function existingRequest(repo: ReturnType<typeof createDiscoveryRequestsRepository>, identity: ReturnType<typeof requestIdentity>) {
  const previous = await repo.findRequest(identity.userId, identity.key);
  if (previous && previous.payloadHash !== identity.payloadHash) throw conflict('Idempotency key already used with another payload', 'idempotency_conflict');
  return previous?.resourceId;
}
