import { badGateway, notFound } from '../../core/errors.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { DataHubRepository } from './datahub.repository.js';
import {
  fakeHarvestRecords,
  parseCkanPackages,
  parseCswRecords,
  parseStacItems,
  parseWfsTypeNames,
  type HarvestedRecord,
} from './connectors/catalog-harvest.js';

const HARVESTABLE = new Set(['CSW', 'CKAN', 'STAC', 'WFS']);

export function createHarvestService(deps: {
  repo: Pick<DataHubRepository, 'findHarvestableEndpoint' | 'upsertCatalogRecord'>;
  taskQueue?: TaskQueue;
  fetcher?: typeof fetch;
}) {
  const fetcher = deps.fetcher ?? fetch;

  async function fetchRecords(url: string, protocol: string, query?: string): Promise<HarvestedRecord[]> {
    if (url.startsWith('local-test://')) return fakeHarvestRecords(url, protocol);
    if (protocol === 'CKAN') {
      const target = new URL(url.includes('package_search') ? url : `${url.replace(/\/$/u, '')}/action/package_search`);
      if (query) target.searchParams.set('q', query);
      target.searchParams.set('rows', '25');
      const response = await fetcher(target);
      if (!response.ok) throw new Error(`CKAN harvest HTTP ${response.status}`);
      return parseCkanPackages(await response.json());
    }
    if (protocol === 'STAC') {
      const target = new URL(url.includes('/search') ? url : `${url.replace(/\/$/u, '')}/search`);
      const response = await fetcher(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ limit: 25, ...(query ? { query: { q: query } } : {}) }),
      });
      if (!response.ok) throw new Error(`STAC harvest HTTP ${response.status}`);
      return parseStacItems(await response.json());
    }
    const target = new URL(url);
    if (protocol === 'CSW') {
      target.searchParams.set('service', 'CSW');
      target.searchParams.set('request', 'GetRecords');
      target.searchParams.set('version', '2.0.2');
      target.searchParams.set('resultType', 'results');
      target.searchParams.set('outputSchema', 'http://www.opengis.net/cat/csw/2.0.2');
      target.searchParams.set('maxRecords', '25');
      if (query) target.searchParams.set('constraint', query);
    } else {
      target.searchParams.set('service', 'WFS');
      target.searchParams.set('request', 'GetCapabilities');
      target.searchParams.set('version', '2.0.0');
    }
    const response = await fetcher(target);
    if (!response.ok) throw new Error(`${protocol} harvest HTTP ${response.status}`);
    const xml = await response.text();
    return protocol === 'CSW' ? parseCswRecords(xml) : parseWfsTypeNames(xml);
  }

  return {
    async enqueueMissing(
      sources: Array<{ endpoints: Array<{ id: string; protocol: string }>; catalogRecords: unknown[] }>,
      query?: string,
    ) {
      if (!deps.taskQueue) return;
      for (const source of sources) {
        if (source.catalogRecords.length > 0) continue;
        const endpoint = source.endpoints.find((item) => HARVESTABLE.has(item.protocol));
        if (!endpoint) continue;
        await deps.taskQueue.enqueue({
          kind: 'datahub-harvest',
          payload: { endpointId: endpoint.id, query },
          taskId: `datahub-harvest-${endpoint.id}`,
        });
      }
    },

    async processHarvest(task: { endpointId: string; query?: string }) {
      const endpoint = await deps.repo.findHarvestableEndpoint(task.endpointId);
      if (!endpoint) throw notFound('Harvestable endpoint not found', 'datahub_endpoint_not_found');
      let records: HarvestedRecord[];
      try {
        records = await fetchRecords(endpoint.url, endpoint.protocol, task.query);
      } catch (error) {
        throw badGateway(`Data Hub harvest failed: ${(error as Error).message}`, 'datahub_harvest_failed');
      }
      for (const record of records) {
        await deps.repo.upsertCatalogRecord({
          dataSourceId: endpoint.dataSourceId,
          dataSourceEndpointId: endpoint.id,
          externalId: record.externalId,
          title: record.title,
          description: record.description,
          keywords: record.keywords,
          format: record.format,
          serviceUri: record.serviceUri ?? (['WFS', 'WMS', 'CSW'].includes(endpoint.protocol) ? endpoint.url : undefined),
          downloadUrl: record.downloadUrl,
        });
      }
    },
  };
}

export type HarvestService = ReturnType<typeof createHarvestService>;
