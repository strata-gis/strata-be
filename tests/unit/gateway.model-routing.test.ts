import { describe, expect, it } from 'vitest';
import { resolveManagedModelRoute } from '../../src/modules/gateway/gateway.model-routing.js';

describe('managed model routing', () => {
  it('resolves the managed alias to Standard and keeps an explicit Lite selection', () => {
    expect(resolveManagedModelRoute('managed-plan')).toMatchObject({
      primaryModel: 'anthropic/claude-sonnet-5.5',
      candidateModels: ['anthropic/claude-sonnet-5.5'],
      maxOutputTokens: 16_384,
    });
    expect(resolveManagedModelRoute().primaryModel).toBe('anthropic/claude-sonnet-5.5');
    expect(resolveManagedModelRoute('anthropic/claude-haiku-5.5')).toMatchObject({
      primaryModel: 'anthropic/claude-haiku-5.5',
      candidateModels: ['anthropic/claude-haiku-5.5'],
    });
  });

  it('routes retired ids to their successor', () => {
    expect(resolveManagedModelRoute('google/gemini-3.5-flash').primaryModel).toBe('anthropic/claude-haiku-5.5');
    expect(resolveManagedModelRoute('anthropic/claude-sonnet-4.6').primaryModel).toBe('anthropic/claude-sonnet-5.5');
    expect(resolveManagedModelRoute('anthropic/claude-opus-4.7')).toMatchObject({
      primaryModel: 'anthropic/claude-sonnet-5.5',
      maxOutputTokens: 16_384,
    });
  });
});
