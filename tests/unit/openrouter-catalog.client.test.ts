import { describe, expect, it } from 'vitest';
import { parseOpenRouterModels } from '../../src/modules/pricing/openrouter-catalog.client.js';

describe('parseOpenRouterModels', () => {
  it('converts per-token USD pricing strings into USD-per-1M-token numbers', () => {
    const models = parseOpenRouterModels({
      data: [
        {
          id: 'anthropic/claude-sonnet-4.6',
          name: 'Claude Sonnet 4.6',
          context_length: 200_000,
          supported_parameters: ['tools', 'temperature'],
          pricing: { prompt: '0.000003', completion: '0.000015' },
        },
      ],
    });

    expect(models).toEqual([
      {
        id: 'anthropic/claude-sonnet-4.6',
        name: 'Claude Sonnet 4.6',
        contextLength: 200_000,
        promptUsdPerMTok: 3,
        completionUsdPerMTok: 15,
        supportsTools: true,
      },
    ]);
  });

  it('skips entries without an id and flags models missing the tools parameter', () => {
    const models = parseOpenRouterModels({
      data: [
        { name: 'no id', pricing: { prompt: '0', completion: '0' } },
        { id: 'openai/gpt-4o-mini', supported_parameters: ['temperature'] },
      ],
    });

    expect(models).toEqual([
      {
        id: 'openai/gpt-4o-mini',
        name: 'openai/gpt-4o-mini',
        contextLength: 0,
        promptUsdPerMTok: 0,
        completionUsdPerMTok: 0,
        supportsTools: false,
      },
    ]);
  });

  it('tolerates a malformed or empty payload', () => {
    expect(parseOpenRouterModels(undefined)).toEqual([]);
    expect(parseOpenRouterModels({})).toEqual([]);
  });
});
