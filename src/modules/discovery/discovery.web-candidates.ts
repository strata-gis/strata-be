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
  const records: HarvestedRecord[] = [];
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
        if (found.length) { records.push(...found.slice(0, 24)); continue; }
      } catch { options.signal?.throwIfAborted(); }
    }
    let d;
    try { d = distribution(publicUrl(url).href); } catch { continue; }
    if (!d) continue;
    if (d.protocol === 'WFS' || d.protocol === 'WMS') {
      try { records.push(...(await harvestPage(firstHarvestUrl({ url, protocol: d.protocol }), d.protocol, { endpointUrl: url, signal: options.signal })).records.slice(0, 24)); }
      catch { records.push({ externalId: stableId(url), title: item.title, keywords: [], distributions: [{ ...d, protocol: 'REFERENCE' }] }); }
    } else records.push({ externalId: stableId(url), title: page.title || item.title, description: item.snippet,
      keywords: [], distributions: [d], metadataUpdatedAt: item.publishedAt });
  }
  const source: CandidateSource = { id: publisher?.id ?? `web-${stableId(item.url)}`, name: publisher?.name ?? pageHost,
    trustLevel: publisher?.trustLevel ?? 'UNVERIFIED', license: '', attribution: publisher?.attribution ?? pageHost,
    endpoints: [{ id: 'web-page', url: item.url, protocol: 'HTTP' }],
    catalogRecords: records.map((record) => ({ ...record, id: record.externalId, metadata: record,
      dataSourceEndpointId: 'web-page', harvestedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) })) };
  return registryCandidates([source], brief, profile, creditsPerMib).map((candidate) => ({ ...candidate, origin: 'web' as const,
    sourceId: publisher?.id, checks: candidate.checks.map((check) => check.id === 'publisher' ? { ...check,
      level: publisher ? 'L1' as const : 'L2' as const, passed: Boolean(publisher && (new URL(candidate.distribution.url).hostname === pageHost || publisher.endpoints.some((e) => { try { return new URL(e.url).hostname === new URL(candidate.distribution.url).hostname; } catch { return false; } }))), evidence: item.url,
      reason: 'Publisher and distribution host must match curated ownership; external hosts require review' } : check) }));
}
