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

/** Drops the Google operators the Serper free plan rejects, including a quoted argument. */
export function simplifySerperQuery(query: string): string {
  return query
    .replace(/\b(?:site|filetype|intitle|inurl|intext|allintitle|allinurl|before|after|cache|related|link):(?:"[^"]*"|'[^']*'|\S+)/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function isSerperFreeAccountRejection(status: number, body: string): boolean {
  return status === 400 && /query pattern not allowed for free accounts/iu.test(body);
}

function serperFailure(status: number, body: string): Error {
  if (isSerperFreeAccountRejection(status, body)) {
    return new Error('The search plan rejected this query pattern. Remove operators such as site: or filetype: and retry.');
  }
  return new Error(`serper search failed with ${status}: ${body.slice(0, 500)}`);
}

function serperItems(body: string): { items: WebSearchItem[] } {
  const data = JSON.parse(body) as {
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

async function serperRequest(config: AppConfig, query: string, limit: number): Promise<{ status: number; ok: boolean; body: string }> {
  const response = await fetchWithRetry('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.SERPER_API_KEY ?? '' },
    body: JSON.stringify({ q: query, num: limit }),
  }, { label: 'serper-search' });
  const body = await response.text().catch(() => '');
  return { status: response.status, ok: response.ok, body };
}

async function serperSearch(config: AppConfig, input: WebSearchInput): Promise<{ items: WebSearchItem[] }> {
  const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);
  let result = await serperRequest(config, input.query, limit);
  if (!result.ok && isSerperFreeAccountRejection(result.status, result.body)) {
    const simplified = simplifySerperQuery(input.query);
    if (simplified && simplified !== input.query.replace(/\s+/gu, ' ').trim()) {
      console.warn(JSON.stringify({
        msg: 'serper free-account query simplified',
        original: input.query.slice(0, 200),
        simplified: simplified.slice(0, 200),
      }));
      result = await serperRequest(config, simplified, limit);
    }
  }
  if (!result.ok) {
    console.warn(JSON.stringify({ msg: 'serper search upstream failure', status: result.status, bodyPreview: result.body.slice(0, 200) }));
    throw serperFailure(result.status, result.body);
  }
  return serperItems(result.body);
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
