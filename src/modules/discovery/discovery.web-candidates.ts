import { publicUrl, publicMetadata } from '../../core/public-http.js';
import { distribution, object, type HarvestedRecord } from '../datahub/connectors/catalog.types.js';
import { parseCkanPackages, parseStacItems } from '../datahub/connectors/catalog-harvest.js';
import { discoveryPageLinks } from './discovery.web-links.js';
import { firstHarvestUrl, harvestPage } from '../datahub/harvest.pages.js';
import type { WebFetchPage } from '../fetch/fetch.provider.js';
import type { WebSearchItem } from '../search/search.provider.js';
import { registryCandidates, stableId, type CandidateSource } from './discovery.candidates.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';

export async function candidatesFromWeb(item: WebSearchItem, page: WebFetchPage,
  publishers: Array<Omit<CandidateSource, 'catalogRecords'>>, brief: DiscoveryBrief, profile: DiscoveryProfile, creditsPerMib: number,
  options: { signal?: AbortSignal; metadata?: typeof publicMetadata } = {}) {
  const pageHost = publicUrl(item.url).hostname;
  // Authority comes from curated registry ownership, never from a page's assertions or model output.
  const publisher = publishers.find((source) => ['OFFICIAL', 'CURATED'].includes(source.trustLevel)
    && source.endpoints.some((endpoint) => { try { return new URL(endpoint.url).hostname === pageHost; } catch { return false; } }));
  const urls = discoveryPageLinks(item.url, page.content);
  const records: Array<HarvestedRecord & { metadataSourceUrl: string }> = [];
  const append = (found: HarvestedRecord[], metadataSourceUrl: string) => records.push(...found.slice(0, 24).map((record) => ({ ...record, metadataSourceUrl })));
  const ownedHost = (url: string) => publisher?.endpoints.some((endpoint) => {
    try { return new URL(endpoint.url).hostname === new URL(url).hostname; } catch { return false; }
  }) === true;
  for (const url of urls) {
    options.signal?.throwIfAborted();
    const target = new URL(url);
    const dataset = target.pathname.match(/\/dataset\/([^/]+)\/?$/u)?.[1];
    if (dataset || /\/collections\/[^/]+\/items(?:\/[^/]+)?\/?$/u.test(target.pathname)) {
      try {
        const api = dataset ? new URL(`/api/3/action/package_show?id=${encodeURIComponent(decodeURIComponent(dataset))}`, target).href : url;
        const response = await (options.metadata ?? publicMetadata)(api, { signal: options.signal });
        if (response.status !== 200) throw new Error(`Dataset metadata HTTP ${response.status}`);
        const payload = object(JSON.parse(response.text));
        const found = dataset ? parseCkanPackages({ result: { results: [payload.result] } })
          : parseStacItems(payload.type === 'Feature' ? { features: [payload] } : payload);
        if (found.length) { append(found, api); continue; }
      } catch { options.signal?.throwIfAborted(); }
    }
    let d;
    try { d = distribution(publicUrl(url).href); } catch { continue; }
    if (!d) continue;
    if (d.protocol === 'WFS' || d.protocol === 'WMS') {
      try { append((await harvestPage(firstHarvestUrl({ url, protocol: d.protocol }), d.protocol, { endpointUrl: url, signal: options.signal })).records, url); }
      catch { append([{ externalId: stableId(url), title: item.title, keywords: [], distributions: [{ ...d, protocol: 'REFERENCE' }] }], url); }
    } else append([{ externalId: stableId(url), title: page.title || item.title, description: item.snippet,
      keywords: [], distributions: [d], metadataUpdatedAt: item.publishedAt }], item.url);
  }
  return records.flatMap((record) => {
    const authority = ownedHost(record.metadataSourceUrl) ? publisher : undefined;
    const metadataHost = new URL(record.metadataSourceUrl).hostname;
    const source: CandidateSource = { id: authority?.id ?? `web-${stableId(record.metadataSourceUrl)}`, name: authority?.name ?? metadataHost,
      trustLevel: authority?.trustLevel ?? 'UNVERIFIED', license: '', attribution: authority?.attribution ?? metadataHost,
      endpoints: [{ id: 'web-page', url: record.metadataSourceUrl, protocol: 'HTTP' }],
      catalogRecords: [{ ...record, id: record.externalId, metadata: record,
        dataSourceEndpointId: 'web-page', harvestedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }] };
    return registryCandidates([source], brief, profile, creditsPerMib).map((candidate) => {
      const trusted = Boolean(authority && ownedHost(candidate.distribution.url));
      return { ...candidate, origin: 'web' as const, sourceId: authority?.id,
        checks: candidate.checks.map((check) => check.id === 'publisher' ? { ...check,
          level: trusted ? 'L1' as const : 'L2' as const, passed: trusted, evidence: record.metadataSourceUrl,
          reason: 'Metadata and distribution hosts must both match curated ownership; external claims require review' } : check) };
    });
  });
}
