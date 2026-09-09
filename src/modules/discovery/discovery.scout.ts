import { matchThemes } from './discovery.themes.js';
import { asBbox, intersects } from '../datahub/spatial.js';
import { playbookFor, type DiscoveryWorkflow } from './playbooks.js';
import type { DiscoveryBrief } from './discovery.intent.js';

export interface ScoutSource {
  id: string;
  slug?: string;
  name: string;
  kind: string;
  territory: string;
  license: string;
  attribution: string;
  trustLevel: string;
  endpoints: Array<{ id: string; protocol: string; url: string }>;
  catalogRecords: Array<{
    id: string;
    title: string;
    externalId: string;
    description?: string | null;
    keywords?: string[];
    bbox?: unknown;
    format?: string | null;
    serviceUri?: string | null;
    dataSourceEndpointId?: string | null;
  }>;
}

export interface ScoutLayer {
  title: string;
  endpointId: string;
  catalogRecordId?: string;
  typeName: string;
  format: 'geojson' | 'zip';
  trustLevel: 'official' | 'known_catalog';
  sourceId: string;
  sourceName: string;
  license: string;
  attribution: string;
  serviceUri: string;
}

function toTrust(value: string): 'official' | 'known_catalog' {
  return value === 'OFFICIAL' ? 'official' : 'known_catalog';
}

export function selectScoutLayers(brief: DiscoveryBrief, sources: ScoutSource[], maxLayers = 6): ScoutLayer[] {
  const playbook = playbookFor(brief.workflow);
  const requested = brief.layerTypes.length ? brief.layerTypes : playbook.layerTypes;
  const layers: ScoutLayer[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (brief.trustedOnly && !['OFFICIAL', 'CURATED'].includes(source.trustLevel)) continue;
    for (const record of source.catalogRecords) {
      const endpoint = source.endpoints.find((item) => item.id === record.dataSourceEndpointId);
      if (!endpoint || !['WFS', 'HTTP'].includes(endpoint.protocol)) continue;
      const extent = asBbox(record.bbox);
      if (brief.bbox && extent && !intersects(brief.bbox, extent)) continue;
      const text = [record.title, record.externalId, record.description, ...(record.keywords ?? [])].join(' ');
      if (!matchThemes(text, requested).length) continue;
      const key = `${endpoint.url}|${record.externalId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      layers.push({
        title: record.title, endpointId: endpoint.id, catalogRecordId: record.id,
        typeName: record.externalId, format: endpoint.protocol === 'HTTP' ? 'zip' : 'geojson',
        trustLevel: toTrust(source.trustLevel), sourceId: source.id, sourceName: source.name,
        license: source.license, attribution: source.attribution, serviceUri: record.serviceUri ?? endpoint.url,
      });
    }
    // A registry HTTP URL is an explicit distribution; WFS names must always come from capabilities.
    if (!source.catalogRecords.length && matchThemes(`${source.name} ${source.kind}`, requested).length) {
      const endpoint = source.endpoints.find((item) => item.protocol === 'HTTP' && /\.zip(?:$|[?#])/iu.test(item.url));
      if (endpoint) layers.push({
        title: source.name, endpointId: endpoint.id, typeName: '', format: 'zip',
        trustLevel: toTrust(source.trustLevel), sourceId: source.id, sourceName: source.name,
        license: source.license, attribution: source.attribution, serviceUri: endpoint.url,
      });
    }
  }
  return layers.slice(0, maxLayers);
}

export function scoutQuery(brief: DiscoveryBrief): { query: string; territory?: string; kinds: string[] } {
  return {
    query: brief.territory ?? brief.comune ?? brief.workflow,
    territory: brief.territory ?? brief.comune,
    kinds: playbookFor(brief.workflow).kinds,
  };
}

export function defaultLayerTypes(workflow: DiscoveryWorkflow): string[] {
  return playbookFor(workflow).layerTypes;
}
