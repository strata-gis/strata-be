import type { AppConfig } from '../../core/config.js';
import { fetchWithRetry } from '../../core/http-retry.js';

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
  const response = await fetchWithRetry(url, {
    headers: { accept: 'application/json', 'x-subscription-token': config.BRAVE_SEARCH_API_KEY ?? '' },
  }, { label: 'brave-search' });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.warn(JSON.stringify({ msg: 'brave search upstream failure', status: response.status, bodyPreview: body.slice(0, 200) }));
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

async function serperSearch(config: AppConfig, input: WebSearchInput): Promise<{ items: WebSearchItem[] }> {
  const response = await fetchWithRetry('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.SERPER_API_KEY ?? '' },
    body: JSON.stringify({ q: input.query, num: Math.min(Math.max(input.limit ?? 5, 1), 10) }),
  }, { label: 'serper-search' });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.warn(JSON.stringify({ msg: 'serper search upstream failure', status: response.status, bodyPreview: body.slice(0, 200) }));
    throw new Error(`serper search failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  const data = (await response.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>;
  };
  return {
    items: (data.organic ?? []).map((item) => ({
      title: item.title ?? '',
      url: item.link ?? '',
      snippet: item.snippet ?? '',
      publishedAt: item.date,
    })),
  };
}

export function createWebSearchProvider(config: AppConfig): WebSearchProvider {
  return {
    search(input) {
      if (config.WEB_SEARCH_PROVIDER === 'brave') return braveSearch(config, input);
      if (config.WEB_SEARCH_PROVIDER === 'serper') return serperSearch(config, input);
      return Promise.resolve(localSearch(input));
    },
  };
}
