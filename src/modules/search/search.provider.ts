import type { AppConfig } from '../../core/config.js';

export interface WebSearchInput {
  query: string;
  limit?: number;
}

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export interface WebSearchProvider {
  search(input: WebSearchInput): Promise<{ items: WebSearchItem[] }>;
}

function localSearch(input: WebSearchInput): { items: WebSearchItem[] } {
  return {
    items: [
      {
        title: `Local web result for ${input.query}`,
        url: 'https://example.invalid/search-result',
        snippet: `Deterministic local-test web search result for: ${input.query}`,
        publishedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      },
    ].slice(0, input.limit ?? 5),
  };
}

async function braveSearch(config: AppConfig, input: WebSearchInput): Promise<{ items: WebSearchItem[] }> {
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', input.query);
  url.searchParams.set('count', String(Math.min(Math.max(input.limit ?? 5, 1), 10)));
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'x-subscription-token': config.BRAVE_SEARCH_API_KEY ?? '' },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`brave search failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  const data = (await response.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };
  return {
    items: (data.web?.results ?? []).map((item) => ({
      title: item.title ?? '',
      url: item.url ?? '',
      snippet: item.description ?? '',
      publishedAt: item.age,
    })),
  };
}

export function createWebSearchProvider(config: AppConfig): WebSearchProvider {
  return {
    search(input) {
      if (config.WEB_SEARCH_PROVIDER === 'brave') return braveSearch(config, input);
      return Promise.resolve(localSearch(input));
    },
  };
}
