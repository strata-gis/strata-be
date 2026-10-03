import { describe, expect, it } from 'vitest';
import { openRouterUpstreamError, parseRetryAfter, providerErrorFields } from '../../src/modules/gateway/gateway.provider-errors.js';
import { insufficientCredits } from '../../src/core/errors.js';

describe('managed provider budget classification', () => {
  it('keeps transient provider budget separate from user credits', () => {
    const error = openRouterUpstreamError(402, JSON.stringify({ error: { metadata: {
      limit_source: 'openrouter_in_flight_budget', reason: 'in_flight_budget_exhausted',
    } } }), '120');
    expect(error).toMatchObject({ code: 'managed_provider_busy', statusCode: 503, recoverable: true, retryAfter: 120 });
    expect(providerErrorFields(error, 'req')).toMatchObject({ request_id: 'req', limit_source: 'openrouter_in_flight_budget' });
    expect(insufficientCredits('https://example.com/credits').statusCode).toBe(402);
  });
  it.each(['openrouter_credits', 'openrouter_key_limit'])('requires operator action for %s', (limit_source) => {
    const error = openRouterUpstreamError(402, JSON.stringify({ error: { metadata: { limit_source } } }), null);
    expect(error).toMatchObject({ code: 'managed_provider_funding_required', recoverable: false, statusCode: 503 });
    expect(error.message).not.toContain('add credits');
  });
  it('parses HTTP dates and refuses partial-output replay', () => {
    expect(parseRetryAfter('Sun, 04 Oct 2026 00:02:00 GMT', Date.parse('2026-10-04T00:00:00Z'))).toBe(120);
    expect(parseRetryAfter('garbage')).toBeUndefined();
    const error = openRouterUpstreamError(503, '{}', null);
    error.partialOutput = true;
    expect(providerErrorFields(error)).toMatchObject({ recoverable: false, partial_output: true });
  });
});
