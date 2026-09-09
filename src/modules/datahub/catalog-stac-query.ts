import { publicMetadata } from '../../core/public-http.js';
import { array, object, string } from './connectors/catalog.types.js';
import type { CatalogPageRequest } from './catalog-query.types.js';
import { matchThemes } from '../discovery/discovery.themes.js';
import { licenseKnown } from '../discovery/discovery.candidates.js';
import { asBbox, intersects } from './spatial.js';

export async function stacQuery(endpoint: string, first: CatalogPageRequest, themes: string[], signal?: AbortSignal) {
  const base = endpoint.replace(/\/search\/?$/u, '').replace(/\/$/u, '');
  const root = await publicMetadata(base, { signal });
  if (root.status !== 200) throw new Error(`STAC capabilities HTTP ${root.status}`);
  const capabilities = object(JSON.parse(root.text));
  const collections: Record<string, unknown>[] = [];
  let pageRequest: CatalogPageRequest | undefined = { url: `${base}/collections?limit=1000` };
  const visited = new Set<string>();
  for (let page = 0; pageRequest && page < 20; page++) {
    const fingerprint = JSON.stringify(pageRequest);
    if (visited.has(fingerprint)) throw new Error('STAC collection pagination loop');
    visited.add(fingerprint);
    const items = await publicMetadata(pageRequest.url, { signal, method: pageRequest.method,
      body: pageRequest.body ? JSON.stringify(pageRequest.body) : undefined,
      headers: pageRequest.method === 'POST' ? { 'content-type': 'application/json' } : undefined });
    if (items.status !== 200) throw new Error(`STAC collections HTTP ${items.status}`);
    const payload = object(JSON.parse(items.text));
    collections.push(...array(payload.collections).map(object));
    const next = array(payload.links).map(object).find((l) => l.rel === 'next');
    if (next?.method && !['GET', 'POST'].includes(String(next.method))) throw new Error('Unsupported STAC collection continuation');
    const previous: CatalogPageRequest = pageRequest;
    pageRequest = typeof next?.href === 'string' ? { url: new URL(next.href, previous.url).href,
      method: next.method === 'POST' ? 'POST' : 'GET', ...(next.method === 'POST'
        ? { body: next.merge ? { ...previous.body, ...object(next.body) } : object(next.body) } : {}) } : undefined;
  }
  if (pageRequest) throw new Error('STAC collection metadata limit reached');
  return selectStacCollections(collections, capabilities, first, themes);
}

export function selectStacCollections(collections: Record<string, unknown>[], capabilities: Record<string, unknown>, first: CatalogPageRequest, themes: string[]) {
  const aoi = asBbox(new URL(first.url).searchParams.get('bbox')?.split(',').map(Number));
  const matched = collections.map((c) => {
    const boxes = array(object(object(c.extent).spatial).bbox).map(asBbox).filter((b) => b !== undefined);
    const resolutions = array(object(c.summaries).gsd).filter((v): v is number => typeof v === 'number' && v > 0);
    return { id: string(c.id), themes: matchThemes(`${c.id} ${c.title ?? ''}`, themes),
      compatible: !aoi || !boxes.length || boxes.some((b) => intersects(b, aoi)),
      licensed: licenseKnown(string(c.license)), resolution: resolutions.length ? Math.min(...resolutions) : Infinity };
  }).filter((c) => c.id && c.themes.length && c.compatible).sort((a, b) => Number(b.licensed) - Number(a.licensed)
    || a.resolution - b.resolution || a.id!.localeCompare(b.id!));
  const selected = new Set<string>();
  for (const theme of themes) { const collection = matched.find((c) => c.themes.includes(theme)); if (collection) selected.add(collection.id!); }
  if (!selected.size) return { request: undefined, collections: [] as Array<{ id: string; title?: string; license?: string }>, reason: 'No declared collection matches the requested profile' };
  const ids = [...selected].slice(0, 4);
  const requests = ids.map((id) => {
    const url = new URL(first.url); url.searchParams.set('collections', id); url.searchParams.set('limit', '20');
    if (array(capabilities.conformsTo).some((v) => typeof v === 'string' && /sort/iu.test(v))) url.searchParams.set('sortby', '-datetime');
    return { url: url.href };
  });
  return { request: { ...requests[0]!, pending: requests.slice(1) }, collections: ids.map((id) => {
    const c = collections.find((item) => item.id === id)!; return { id, title: string(c.title), license: string(c.license) };
  }), reason: 'Declared collections ranked by license and resolution; independent searches preserve requirement diversity' };
}
