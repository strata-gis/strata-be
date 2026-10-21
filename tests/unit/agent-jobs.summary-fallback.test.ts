import { describe, expect, it } from 'vitest';
import { createAppError } from '../../src/core/errors.js';
import { summaryFallbackReason } from '../../src/modules/agent-jobs/ai/summary-fallback.js';

describe('summary fallback', () => {
  const live = new AbortController().signal;

  it('falls back to the template on any gateway or provider error and on model timeouts', () => {
    expect(summaryFallbackReason(createAppError({ code: 'managed_provider_error', statusCode: 502, message: 'upstream 401' }), live)).toBe('managed_provider_error');
    expect(summaryFallbackReason(createAppError({ code: 'agent_job_budget_exhausted', statusCode: 402, message: 'budget' }), live)).toBe('agent_job_budget_exhausted');
    expect(summaryFallbackReason(Object.assign(new Error('timed out'), { name: 'TimeoutError' }), live)).toBe('model_timeout');
  });

  it('lets cancellations and bugs propagate', () => {
    const cancelled = new AbortController();
    cancelled.abort();
    expect(summaryFallbackReason(createAppError({ code: 'managed_provider_error', statusCode: 502, message: 'x' }), cancelled.signal)).toBeNull();
    expect(summaryFallbackReason(new TypeError('undefined is not a function'), live)).toBeNull();
  });
});
