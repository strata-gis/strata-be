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
  const preferred = sources.filter((source) => playbook.kinds.includes(source.kind));
  const pool = preferred.length > 0 ? preferred : sources;
  const layers: ScoutLayer[] = [];
  for (const source of pool) {
    const extractable = source.endpoints.filter((endpoint) => endpoint.protocol === 'WFS' || endpoint.protocol === 'HTTP');
    if (extractable.length === 0) continue;
    const records = source.catalogRecords.slice(0, 2);
    if (records.length > 0) {
      for (const record of records) {
        const endpoint = source.endpoints.find((item) => item.id === record.dataSourceEndpointId)
          ?? extractable[0]!;
        if (endpoint.protocol !== 'WFS' && endpoint.protocol !== 'HTTP') continue;
        layers.push({
          title: record.title,
          endpointId: endpoint.id,
          catalogRecordId: record.id,
          typeName: record.externalId,
          format: endpoint.protocol === 'HTTP' ? 'zip' : 'geojson',
          trustLevel: toTrust(source.trustLevel),
          sourceId: source.id,
          sourceName: source.name,
          license: source.license,
          attribution: source.attribution,
          serviceUri: record.serviceUri ?? endpoint.url,
        });
      }
      continue;
    }
    const endpoint = extractable[0]!;
    layers.push({
      title: source.name,
      endpointId: endpoint.id,
      typeName: source.slug ?? source.name,
      format: endpoint.protocol === 'HTTP' ? 'zip' : 'geojson',
      trustLevel: toTrust(source.trustLevel),
      sourceId: source.id,
      sourceName: source.name,
      license: source.license,
      attribution: source.attribution,
      serviceUri: endpoint.url,
    });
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
