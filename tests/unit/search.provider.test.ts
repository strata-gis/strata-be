import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/core/config.js';
import { createWebSearchProvider, simplifySerperQuery } from '../../src/modules/search/search.provider.js';

const serperConfig = { WEB_SEARCH_PROVIDER: 'serper', SERPER_API_KEY: 'test-key' } as AppConfig;
const freeRejection = JSON.stringify({ message: 'Query pattern not allowed for free accounts.', statusCode: 400 });

function queriesOf(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)).q as string);
}

describe('Serper free-account query retry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('leaves a plain query unchanged', () => {
    expect(simplifySerperQuery('ortofoto recente Lazio Amatrice')).toBe('ortofoto recente Lazio Amatrice');
  });

  it('strips advanced operators and their quoted arguments', () => {
    expect(simplifySerperQuery('site:"geoportale.regione.lazio.it" ortofoto filetype:pdf')).toBe('ortofoto');
  });

  it('searches a plain query once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ organic: [{ title: 'Hit', link: 'https://example.test', snippet: 'ok' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await createWebSearchProvider(serperConfig).search({ query: 'ortofoto Lazio Amatrice' });
    expect(queriesOf(fetchMock)).toEqual(['ortofoto Lazio Amatrice']);
    expect(result.items[0]?.title).toBe('Hit');
  });

  it('retries once without the rejected operators', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const query = JSON.parse(String(init?.body)).q as string;
      if (query.includes('site:')) return new Response(freeRejection, { status: 400 });
      return new Response(JSON.stringify({ organic: [{ title: 'Ortofoto', link: 'https://example.test/orto', snippet: '2023' }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await createWebSearchProvider(serperConfig).search({ query: 'site:geoportale.regione.lazio.it ortofoto AGEA' });
    expect(queriesOf(fetchMock)).toEqual(['site:geoportale.regione.lazio.it ortofoto AGEA', 'ortofoto AGEA']);
    expect(result.items[0]?.title).toBe('Ortofoto');
  });

  it('does not retry a query that is only a rejected operator', async () => {
    const fetchMock = vi.fn(async () => new Response(freeRejection, { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createWebSearchProvider(serperConfig).search({ query: 'site:geoportale.regione.lazio.it' }))
      .rejects.toThrow('The search plan rejected this query pattern');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
