import { describe, expect, it } from 'vitest';
import { resolveManagedModelRoute } from '../../src/modules/gateway/gateway.model-routing.js';

describe('managed model routing', () => {
  it('resolves the managed alias by tier and retains a direct Pro selection on PRO', () => {
    expect(resolveManagedModelRoute('FREE', 'managed-plan')).toMatchObject({
      primaryModel: 'google/gemini-3.5-flash',
      candidateModels: ['google/gemini-3.5-flash'],
      maxOutputTokens: 16_384,
    });
    expect(resolveManagedModelRoute('PRO', 'managed-plan')).toMatchObject({
      primaryModel: 'anthropic/claude-sonnet-4.6',
      candidateModels: ['google/gemini-3.5-flash', 'anthropic/claude-sonnet-4.6', 'anthropic/claude-opus-4.7'],
    });
    expect(resolveManagedModelRoute('ULTRA', 'managed-plan')).toMatchObject({
      primaryModel: 'anthropic/claude-opus-4.7',
      maxOutputTokens: 32_768,
    });
    expect(resolveManagedModelRoute('PRO', 'anthropic/claude-opus-4.7').primaryModel).toBe('anthropic/claude-opus-4.7');
  });
});
