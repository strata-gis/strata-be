import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SSE_KEEPALIVE,
  clientClosedWithoutOutput,
  startSseHeartbeat,
  upstreamAbortError,
} from '../../src/modules/gateway/gateway.stream-lifetime.js';

describe('gateway stream lifetime', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes a keepalive after silence and skips it while bytes arrive', () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const heartbeat = startSseHeartbeat({
      intervalMs: 15_000,
      write: (chunk) => writes.push(chunk),
      shouldWrite: () => true,
    });

    vi.advanceTimersByTime(15_000);
    expect(writes).toEqual([SSE_KEEPALIVE]);

    vi.advanceTimersByTime(5_000);
    heartbeat.touch();
    vi.advanceTimersByTime(10_000);
    expect(writes).toEqual([SSE_KEEPALIVE]);

    vi.advanceTimersByTime(15_000);
    expect(writes).toEqual([SSE_KEEPALIVE, SSE_KEEPALIVE]);
    heartbeat.stop();
  });

  it('does not write a keepalive once the client is gone', () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    let open = true;
    const heartbeat = startSseHeartbeat({
      intervalMs: 15_000,
      write: (chunk) => writes.push(chunk),
      shouldWrite: () => open,
    });
    open = false;
    vi.advanceTimersByTime(15_000);
    expect(writes).toEqual([]);
    heartbeat.stop();
  });

  it('refuses to settle a client that left before any output', () => {
    expect(clientClosedWithoutOutput(true, false)).toBe(true);
    expect(clientClosedWithoutOutput(true, true)).toBe(false);
    expect(clientClosedWithoutOutput(false, false)).toBe(false);
  });

  it('names a deadline abort separately from a client disconnect', () => {
    const timeout = AbortSignal.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    const client = AbortSignal.abort('client_disconnected');

    expect(upstreamAbortError(timeout, false)).toMatchObject({
      code: 'upstream_timeout',
      statusCode: 504,
    });
    expect(upstreamAbortError(client, true)).toMatchObject({
      code: 'client_disconnected',
      statusCode: 499,
      partialOutput: true,
    });
    expect(upstreamAbortError(new AbortController().signal, false)).toBeUndefined();
  });
});
