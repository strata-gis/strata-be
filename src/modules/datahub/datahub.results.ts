import { catalogFormatForEndpoint } from './connectors/http-zip.connector.js';
import type { DataHubRepository } from './datahub.repository.js';
import type { CatalogSearchItemResult } from '../search/search.service.js';

export type RankedCatalogItem = CatalogSearchItemResult & { rank: number };

function trustRank(value: string): number {
  return value === 'OFFICIAL' ? 3 : value === 'CURATED' ? 2 : 1;
}

export function formatSourceResults(
  sources: Awaited<ReturnType<DataHubRepository['findSourceMatches']>>,
): RankedCatalogItem[] {
  const items: RankedCatalogItem[] = [];
  for (const source of sources) {
    const records: RankedCatalogItem[] = source.catalogRecords.map((record) => ({
      title: record.title,
      url: record.downloadUrl ?? record.serviceUri ?? source.endpoints[0]?.url ?? '',
      snippet: record.description ?? `${source.name} — ${source.territory}`,
      sourceHost: record.serviceUri ? new URL(record.serviceUri).hostname : '',
      trustLevel: source.trustLevel === 'OFFICIAL' ? 'official' as const : 'known_catalog' as const,
      format: record.format ?? catalogFormatForEndpoint(source.endpoints[0]?.protocol ?? '', source.endpoints[0]?.url ?? ''),
      reason: `Registry record from ${source.name}.`,
      license: source.license,
      attribution: source.attribution,
      serviceUri: record.serviceUri ?? undefined,
      sourceId: source.id,
      endpointId: source.endpoints.find((e) => e.id === record.dataSourceEndpointId && ['WFS', 'HTTP'].includes(e.protocol))?.id,
      catalogRecordId: record.id,
      typeName: source.endpoints.some((e) => e.id === record.dataSourceEndpointId && e.protocol === 'WFS') ? record.externalId : undefined,
      registryFirst: true as const,
      rank: trustRank(source.trustLevel) + 1,
    }));
    if (records.length > 0) {
      items.push(...records);
      continue;
    }
    items.push(...source.endpoints.map((endpoint): RankedCatalogItem => ({
      title: source.name,
      url: endpoint.url,
      snippet: `${source.kind} — ${source.territory}`,
      sourceHost: new URL(endpoint.url).hostname,
      trustLevel: source.trustLevel === 'OFFICIAL' ? 'official' as const : 'known_catalog' as const,
      format: catalogFormatForEndpoint(endpoint.protocol, endpoint.url),
      reason: `Curated ${source.trustLevel.toLowerCase()} registry source.`,
      license: source.license,
      attribution: source.attribution,
      serviceUri: ['WFS', 'WMS'].includes(endpoint.protocol) ? endpoint.url : undefined,
      sourceId: source.id,
      endpointId: endpoint.id,
      registryFirst: true as const,
      rank: trustRank(source.trustLevel),
    })));
  }
  return items.filter((item) => item.url.length > 0);
}
