import type { AppConfig } from '../../core/config.js';
import { publicMetadata } from '../../core/public-http.js';
import { fetchWithRetry } from '../../core/http-retry.js';
import { parseWfsTypeNames } from '../datahub/connectors/catalog-harvest.xml.js';
import { parseWmsLayers } from '../datahub/connectors/catalog-wms.js';
import type { HarvestedRecord } from '../datahub/connectors/catalog.types.js';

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

export type OgcCapabilitiesService = 'WMS' | 'WFS' | 'WMTS';

function searchParam(url: URL, name: string): string | undefined {
  for (const [key, value] of url.searchParams) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

/** OGC GetCapabilities documents are XML catalogs, not HTML pages. Jina times out rendering them. */
export function ogcCapabilitiesService(urlText: string): OgcCapabilitiesService | null {
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    return null;
  }
  if (searchParam(url, 'request')?.toLowerCase() !== 'getcapabilities') return null;
  const service = searchParam(url, 'service')?.toUpperCase();
  if (service === 'WFS' || service === 'WMTS' || service === 'WMS') return service;
  if (!service) return 'WMS';
  return null;
}

function capabilitiesError(error: unknown): Error {
  const message = error instanceof Error ? error.message : 'Capabilities request failed';
  if (/exceeds 8 MiB/iu.test(message)) return new Error('Capabilities document is too large to read (over 8 MiB).');
  if (/Invalid catalog XML|XML structure|external entities/iu.test(message)) {
    return new Error(`Capabilities document could not be read: ${message}`);
  }
  return new Error(`Capabilities service is unreachable: ${message}`);
}

function layerLine(record: HarvestedRecord): string {
  const title = record.title && record.title !== record.externalId ? ` — ${record.title}` : '';
  const bbox = record.bbox ? ` [${record.bbox.join(', ')}]` : '';
  return `- ${record.externalId}${title}${bbox}`;
}

export function formatCapabilitiesPage(url: string, service: OgcCapabilitiesService, xml: string): WebFetchPage {
  const records = service === 'WFS' ? parseWfsTypeNames(xml, url) : parseWmsLayers(xml, url);
  const chosen = records.length > 0 || service !== 'WMTS' ? records : parseWfsTypeNames(xml, url);
  const unique = [...new Map(chosen.map((record) => [record.externalId, record])).values()];
  const lines = unique.map(layerLine);
  const body = lines.length > 0
    ? lines.join('\n')
    : 'Capabilities document contained no recognizable layers.';
  return {
    title: `${service} capabilities for ${new URL(url).hostname}`,
    content: `# OGC GetCapabilities\n\nSource: ${url}\n\n${body}`,
  };
}

async function fetchCapabilities(input: WebFetchInput, service: OgcCapabilitiesService): Promise<WebFetchPage> {
  try {
    const result = await publicMetadata(input.url, { signal: input.signal });
    if (result.status !== 200) {
      throw new Error(`HTTP ${result.status}`);
    }
    return formatCapabilitiesPage(input.url, service, result.text);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Capabilities ')) throw error;
    throw capabilitiesError(error);
  }
}

async function jinaFetch(config: AppConfig, input: WebFetchInput): Promise<WebFetchPage> {
  const capabilities = ogcCapabilitiesService(input.url);
  if (capabilities) return fetchCapabilities(input, capabilities);
  // Jina Reader does the actual page retrieval remotely, so this server never
  // fetches arbitrary HTML itself (no SSRF surface). Works keyless at a lower rate limit.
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
