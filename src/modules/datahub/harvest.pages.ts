import { parseWmsLayers } from './connectors/catalog-wms.js';
import { publicMetadata } from '../../core/public-http.js';
import { parseCkanPackages, parseCswRecords, parseStacItems, parseWfsTypeNames, fakeHarvestRecords } from './connectors/catalog-harvest.js';
import { array, object, string, type HarvestedRecord } from './connectors/catalog.types.js';
import { descendants, parseCatalogXml } from './connectors/catalog.xml.js';
import type { CatalogPageRequest } from './catalog-query.types.js';

const PAGE_SIZE = 100;
export interface HarvestPage { records: HarvestedRecord[]; next?: string; nextRequest?: CatalogPageRequest; etag?: string; lastModified?: string; notModified?: boolean }
export function firstHarvestUrl(endpoint: { url: string; protocol: string }, bbox?: number[], datasetQuery?: string) {
  if (endpoint.url.startsWith('local-test://')) return endpoint.url;
  const { protocol } = endpoint;
  const url = new URL(protocol === 'CKAN' && !endpoint.url.includes('package_search')
    ? `${endpoint.url.replace(/\/$/u, '')}/action/package_search`
    : protocol === 'STAC' && !endpoint.url.includes('/search') ? `${endpoint.url.replace(/\/$/u, '')}/search` : endpoint.url);
  if (protocol === 'CKAN') { url.searchParams.set('rows', String(PAGE_SIZE)); url.searchParams.set('start', '0');
    if (datasetQuery) url.searchParams.set('q', datasetQuery); }
  if (protocol === 'STAC') {
    url.searchParams.set('limit', String(PAGE_SIZE));
    if (bbox) url.searchParams.set('bbox', bbox.join(','));
  }
  if (['WFS', 'WMS', 'CSW'].includes(protocol)) {
    url.searchParams.set('service', protocol);
    url.searchParams.set('request', protocol === 'CSW' ? 'GetRecords' : 'GetCapabilities');
    url.searchParams.set('version', protocol === 'WMS' ? '1.3.0' : protocol === 'WFS' ? '2.0.0' : '2.0.2');
    if (protocol === 'CSW') {
      url.searchParams.set('resultType', 'results'); url.searchParams.set('elementSetName', 'full');
      url.searchParams.set('maxRecords', String(PAGE_SIZE)); url.searchParams.set('startPosition', '1');
    }
  }
  return url.href;
}
export async function harvestPage(url: string, protocol: string, options: {
  signal?: AbortSignal; fetcher?: typeof fetch; etag?: string | null; lastModified?: string | null; endpointUrl: string;
  method?: 'GET' | 'POST'; body?: Record<string, unknown>;
}): Promise<HarvestPage> {
  if (url.startsWith('local-test://')) return { records: fakeHarvestRecords(url, protocol) };
  const headers: Record<string, string> = {};
  if (options.etag) headers['if-none-match'] = options.etag;
  if (options.lastModified) headers['if-modified-since'] = options.lastModified;
  if (options.method === 'POST') headers['content-type'] = 'application/json';
  const request = { headers, method: options.method, body: options.body ? JSON.stringify(options.body) : undefined, signal: options.signal };
  const response = options.fetcher ? await fixtureResponse(options.fetcher, url, request) : await publicMetadata(url, request);
  if (response.status === 304) return { records: [], notModified: true };
  if (response.status < 200 || response.status >= 300) throw new Error(`${protocol} harvest HTTP ${response.status}`);
  const metadata = { etag: string(response.headers.etag), lastModified: string(response.headers['last-modified']) };
  if (protocol === 'WMS') return { ...metadata, records: parseWmsLayers(response.text, options.endpointUrl) };
  if (protocol === 'WFS') return { ...metadata, records: parseWfsTypeNames(response.text, options.endpointUrl) };
  if (protocol === 'CSW') {
    const result = object(descendants(parseCatalogXml(response.text), 'SearchResults')[0]);
    const next = Number(result['@_nextRecord']);
    const target = new URL(url);
    if (next > Number(target.searchParams.get('startPosition'))) target.searchParams.set('startPosition', String(next));
    return { records: parseCswRecords(response.text), next: next > Number(new URL(url).searchParams.get('startPosition')) ? target.href : undefined };
  }
  const payload = object(JSON.parse(response.text));
  if (protocol === 'CKAN') {
    if (payload.success === false) throw new Error('CKAN reported failure');
    const result = object(payload.result);
    const target = new URL(url);
    const offset = Number(target.searchParams.get('start')) + array(result.results).length;
    target.searchParams.set('start', String(offset));
    return { records: parseCkanPackages(payload, options.endpointUrl), next: offset < Number(result.count) && array(result.results).length > 0 ? target.href : undefined };
  }
  const next = array(payload.links).map(object).find((link) => link.rel === 'next');
  if (next?.method && !['GET', 'POST'].includes(String(next.method))) throw new Error('STAC next page method is unsupported');
  const nextUrl = typeof next?.href === 'string' ? new URL(next.href, url).href : undefined;
  return { records: parseStacItems(payload), next: nextUrl, nextRequest: nextUrl ? { url: nextUrl,
    method: next?.method === 'POST' ? 'POST' : 'GET',
    ...(next?.method === 'POST' ? { body: next.merge ? { ...options.body, ...object(next.body) } : object(next.body) } : {}) } : undefined };
}
async function fixtureResponse(fetcher: typeof fetch, url: string, request: RequestInit) {
  const response = await fetcher(url, { ...request, signal: request.signal ?? AbortSignal.timeout(30_000) });
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) for await (const chunk of response.body) {
    if ((size += chunk.length) > 8 * 1024 * 1024) throw new Error('Metadata response exceeds 8 MiB');
    chunks.push(chunk);
  }
  return { status: response.status, headers: Object.fromEntries(response.headers), text: Buffer.concat(chunks).toString() };
}
