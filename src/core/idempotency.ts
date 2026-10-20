import { createHash } from 'node:crypto';
import { badRequest } from './errors.js';

/** Deterministic JSON: object keys sorted, undefined values dropped. Used to hash request payloads. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

export function payloadHash(kind: string, payload: unknown): string {
  return createHash('sha256').update(canonical({ kind, payload })).digest('hex');
}

/** Validates an Idempotency-Key and binds it to the user, the request kind and the payload hash. */
export function requestIdentity(userId: string, key: unknown, kind: string, payload: unknown) {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,128}$/u.test(key)) throw badRequest('Idempotency-Key is required (1–128 printable characters)', 'idempotency_key_required');
  return { userId, key, kind, payloadHash: payloadHash(kind, payload) };
}

export type RequestIdentity = ReturnType<typeof requestIdentity>;
