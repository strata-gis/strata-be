import { publicUrl } from '../../core/public-http.js';
import { distribution, type HarvestedRecord } from '../datahub/connectors/catalog.types.js';
import { firstHarvestUrl, harvestPage } from '../datahub/harvest.pages.js';
import type { WebFetchPage } from '../fetch/fetch.provider.js';
import type { WebSearchItem } from '../search/search.provider.js';
import { registryCandidates, stableId, type CandidateSource } from './discovery.candidates.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';

export async function candidatesFromWeb(item: WebSearchItem, page: WebFetchPage,
  publishers: Array<Omit<CandidateSource, 'catalogRecords'>>, brief: DiscoveryBrief, profile: DiscoveryProfile, creditsPerMib: number) {
  const pageHost = publicUrl(item.url).hostname;
  // Authority comes from curated registry ownership, never from a page's assertions or model output.
  const publisher = publishers.find((source) => ['OFFICIAL', 'CURATED'].includes(source.trustLevel)
    && source.endpoints.some((endpoint) => { try { return new URL(endpoint.url).hostname === pageHost; } catch { return false; } }));
  const urls = [...new Set([item.url, ...page.content.slice(0, 100_000).matchAll(/https?:\/\/[^\s<>"'\])]+/gu)].map((value) => typeof value === 'string' ? value : value[0]))].slice(0, 12);
  const records: HarvestedRecord[] = [];
  for (const url of urls) {
    let d;
    try { d = distribution(publicUrl(url).href); } catch { continue; }
    if (!d) continue;
    if (d.protocol === 'WFS' || d.protocol === 'WMS') {
      try { records.push(...(await harvestPage(firstHarvestUrl({ url, protocol: d.protocol }), d.protocol, { endpointUrl: url })).records.slice(0, 24)); }
      catch { records.push({ externalId: stableId(url), title: item.title, keywords: [], distributions: [{ ...d, protocol: 'REFERENCE' }] }); }
    } else records.push({ externalId: stableId(url), title: page.title || item.title, description: item.snippet,
      keywords: [], distributions: [d], updatedAt: item.publishedAt });
  }
  const source: CandidateSource = { id: publisher?.id ?? `web-${stableId(item.url)}`, name: publisher?.name ?? pageHost,
    trustLevel: publisher?.trustLevel ?? 'UNVERIFIED', license: publisher?.license ?? '', attribution: publisher?.attribution ?? pageHost,
    endpoints: [{ id: 'web-page', url: item.url, protocol: 'HTTP' }],
    catalogRecords: records.map((record) => ({ ...record, id: record.externalId, metadata: record,
      dataSourceEndpointId: 'web-page', harvestedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) })) };
  return registryCandidates([source], brief, profile, creditsPerMib).map((candidate) => ({ ...candidate, origin: 'web' as const,
    sourceId: publisher?.id, checks: candidate.checks.map((check) => check.id === 'publisher' ? { ...check,
      level: publisher ? 'L1' as const : 'L2' as const, passed: Boolean(publisher && (new URL(candidate.distribution.url).hostname === pageHost || publisher.endpoints.some((e) => { try { return new URL(e.url).hostname === new URL(candidate.distribution.url).hostname; } catch { return false; } }))), evidence: item.url,
      reason: 'Publisher and distribution host must match curated ownership; external hosts require review' } : check) }));
}
