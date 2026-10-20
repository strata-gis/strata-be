import { describe, expect, it } from 'vitest';
import { canonical, payloadHash, requestIdentity } from '../../src/core/idempotency.js';

describe('core idempotency', () => {
  it('serializes objects with sorted keys and drops undefined values', () => {
    expect(canonical({ b: 1, a: [2, { d: undefined, c: 'x' }] })).toBe('{"a":[2,{"c":"x"}],"b":1}');
    expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
  });

  it('binds a key to the user, kind and payload hash', () => {
    const identity = requestIdentity('user_1', 'key-1', 'agent_job', { x: 1 });
    expect(identity).toEqual({ userId: 'user_1', key: 'key-1', kind: 'agent_job', payloadHash: payloadHash('agent_job', { x: 1 }) });
    expect(payloadHash('agent_job', { x: 1 })).not.toBe(payloadHash('agent_job', { x: 2 }));
    expect(payloadHash('agent_job', { x: 1 })).not.toBe(payloadHash('discovery_plan', { x: 1 }));
  });

  it('rejects missing or non-printable keys', () => {
    expect(() => requestIdentity('user_1', undefined, 'k', {})).toThrow(expect.objectContaining({ code: 'idempotency_key_required' }));
    expect(() => requestIdentity('user_1', 'has space', 'k', {})).toThrow(expect.objectContaining({ code: 'idempotency_key_required' }));
    expect(() => requestIdentity('user_1', 'x'.repeat(129), 'k', {})).toThrow(expect.objectContaining({ code: 'idempotency_key_required' }));
  });
});
