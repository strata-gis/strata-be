import { afterEach, describe, expect, it, vi } from 'vitest';
import { startLocalTaskRunner } from '../../src/core/local-task-runner.js';
import type { AppConfig } from '../../src/core/config.js';

const app = { log: { error: vi.fn() } } as never;

afterEach(() => { vi.useRealTimers(); });

describe('local task runner', () => {
  it('drains pending tasks and schedules the agent-jobs reconciler in development', async () => {
    vi.useFakeTimers();
    const queue = { enqueue: vi.fn(async () => undefined), pendingCount: vi.fn(() => 1), drain: vi.fn(async () => undefined) };
    const stop = startLocalTaskRunner(app, { LOCAL_TASK_DRAIN_MS: 500, AGENT_JOBS_ENABLED: true } as AppConfig, queue);
    await vi.advanceTimersByTimeAsync(500);
    expect(queue.drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.enqueue).toHaveBeenCalledWith({ kind: 'agent-jobs-reconcile', payload: {} });
    stop();
  });

  it('does nothing when disabled or with the Cloud Tasks queue', () => {
    const cloud = { enqueue: vi.fn() };
    expect(startLocalTaskRunner(app, { LOCAL_TASK_DRAIN_MS: 0 } as AppConfig, cloud)).toBeTypeOf('function');
    expect(startLocalTaskRunner(app, { LOCAL_TASK_DRAIN_MS: 500 } as AppConfig, cloud)).toBeTypeOf('function');
    expect(cloud.enqueue).not.toHaveBeenCalled();
  });
});
