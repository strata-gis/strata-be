import type { AppConfig } from '../../core/config.js';
import { fetchWithRetry } from '../../core/http-retry.js';

export interface WebFetchInput {
  url: string;
  signal?: AbortSignal;
}

export interface WebFetchPage {
  title: string;
  content: string;
}

export interface WebFetchProvider {
  fetchPage(input: WebFetchInput): Promise<WebFetchPage>;
}

function localFetch(input: WebFetchInput): WebFetchPage {
  const paragraph =
    'Deterministic local-test paragraph for web fetch integration tests. ' +
    'It repeats so truncation limits can be exercised without a network call. ';
  return {
    title: `Local fetch result for ${input.url}`,
    content: `# Local fetch result\n\nSource: ${input.url}\n\n${paragraph.repeat(40)}`,
  };
}

async function jinaFetch(config: AppConfig, input: WebFetchInput): Promise<WebFetchPage> {
  // Jina Reader does the actual page retrieval remotely, so this server never
  // fetches arbitrary URLs itself (no SSRF surface). Works keyless at a lower rate limit.
  // x-timeout makes Jina wait for JS-rendered pages; without it they can come back empty.
  const headers: Record<string, string> = { accept: 'application/json', 'x-timeout': '15' };
  if (config.JINA_API_KEY) headers.authorization = `Bearer ${config.JINA_API_KEY}`;
  const response = await fetchWithRetry(`https://r.jina.ai/${input.url}`, { headers, signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(input.signal ? [input.signal] : [])]) }, { label: 'jina-reader' });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.warn(
      JSON.stringify({
        msg: 'jina reader upstream failure',
        status: response.status,
        host: new URL(input.url).hostname,
        bodyPreview: body.slice(0, 200),
      }),
    );
    throw new Error(`jina reader failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  const data = (await response.json()) as { data?: { title?: string; content?: string } };
  return {
    title: data.data?.title ?? '',
    content: data.data?.content ?? '',
  };
}

export function createWebFetchProvider(config: AppConfig): WebFetchProvider {
  return {
    fetchPage(input) {
      if (config.WEB_FETCH_PROVIDER === 'jina') return jinaFetch(config, input);
      return Promise.resolve(localFetch(input));
    },
  };
}
