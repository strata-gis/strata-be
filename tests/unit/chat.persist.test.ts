import { describe, expect, it } from 'vitest';
import {
  conversationTitle,
  PERSIST_CONTENT_CAP,
  resolvePersistSessionId,
  sanitizePersistedText,
} from '../../src/modules/chat/chat.persist.js';

describe('chat.persist', () => {
  it('resolves session key from sessionId, client session, session_id, then request id', () => {
    expect(resolvePersistSessionId({ sessionId: 'a', agentClientSessionId: 'b', session_id: 'c', requestId: 'r' })).toBe('a');
    expect(resolvePersistSessionId({ agentClientSessionId: 'b', session_id: 'c', requestId: 'r' })).toBe('b');
    expect(resolvePersistSessionId({ session_id: 'c', requestId: 'r' })).toBe('c');
    expect(resolvePersistSessionId({ requestId: 'r' })).toBe('req:r');
  });

  it('builds a short title from the first user text', () => {
    expect(conversationTitle('  hello   world  ')).toBe('hello world');
    expect(conversationTitle('x'.repeat(90))).toBe(`${'x'.repeat(79)}…`);
    expect(conversationTitle('   ')).toBe('Untitled chat');
  });

  it('redacts WKT and image payloads instead of dropping the turn', () => {
    const text = [
      'Buffer around POINT(12.3 45.6) and SRID=4326;POLYGON((0 0,1 1,0 1,0 0))',
      'see data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    ].join(' ');
    const sanitized = sanitizePersistedText(text) ?? '';
    expect(sanitized).toContain('[geometry redacted]');
    expect(sanitized).toContain('[image omitted]');
    expect(sanitized).not.toContain('POINT(');
    expect(sanitized).not.toContain('data:image');
    expect(sanitizePersistedText(`token ${'A'.repeat(80)}`)).toBe('token [binary omitted]');
    expect(sanitized.length).toBeLessThanOrEqual(PERSIST_CONTENT_CAP);
  });
});
