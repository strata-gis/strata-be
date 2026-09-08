import { badGateway, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { DataHubRepository } from './datahub.repository.js';
import { firstHarvestUrl, harvestPage } from './harvest.pages.js';

const HARVESTABLE = new Set(['CSW', 'CKAN', 'STAC', 'WFS', 'WMS']);
export function createHarvestService(deps: {
  repo: Pick<DataHubRepository, 'findHarvestableEndpoint' | 'upsertCatalogRecord'>
    & Partial<Pick<DataHubRepository, 'findHarvest' | 'claimHarvest' | 'finishHarvest' | 'refreshHarvestRecords'>>;
  taskQueue?: TaskQueue;
  fetcher?: typeof fetch;
}) {
  return {
    async enqueueMissing(sources: Array<{ endpoints: Array<{ id: string; protocol: string }>; catalogRecords: unknown[] }>, _query?: string) {
      if (!deps.taskQueue) return;
      for (const source of sources) for (const endpoint of source.endpoints) {
        if (!HARVESTABLE.has(endpoint.protocol)) continue;
        const state = await deps.repo.findHarvest?.(endpoint.id);
        if (state?.expiresAt && state.expiresAt > new Date()) continue;
        await deps.taskQueue.enqueue({ kind: 'datahub-harvest', payload: { endpointId: endpoint.id },
          taskId: `datahub-harvest-${endpoint.id}-${Math.floor(Date.now() / 300_000)}` });
      }
    },
    async processHarvest(task: { endpointId: string; query?: string; signal?: AbortSignal }) {
      const endpoint = await deps.repo.findHarvestableEndpoint(task.endpointId);
      if (!endpoint) throw notFound('Harvestable endpoint not found', 'datahub_endpoint_not_found');
      const previous = await deps.repo.findHarvest?.(endpoint.id);
      const claim = await deps.repo.claimHarvest?.(endpoint.id);
      if (claim?.count === 0) return { cached: true, status: previous?.status ?? 'RUNNING' };
      let pageCount = 0;
      const seen = new Set<string>();
      const ids = new Set<string>();
      let etag: string | undefined;
      let lastModified: string | undefined;
      try {
        let url: string | undefined = firstHarvestUrl(endpoint);
        while (url && pageCount < 20) {
          task.signal?.throwIfAborted();
          if (seen.has(url)) throw new Error('Catalog pagination loop');
          seen.add(url);
          const page = await harvestPage(url, endpoint.protocol, { endpointUrl: endpoint.url, fetcher: deps.fetcher, signal: task.signal,
            etag: endpoint.protocol === 'WFS' ? previous?.etag : undefined,
            lastModified: endpoint.protocol === 'WFS' ? previous?.lastModified : undefined });
          pageCount++;
          if (page.notModified) {
            await deps.repo.refreshHarvestRecords?.(endpoint.id);
            await deps.repo.finishHarvest?.(endpoint.id, { status: 'SUCCEEDED', pageCount,
              recordCount: previous?.recordCount ?? 0 });
            return { cached: true, status: 'SUCCEEDED' };
          }
          etag = page.etag; lastModified = page.lastModified;
          for (const record of page.records) {
            if (ids.has(record.externalId)) continue;
            ids.add(record.externalId);
            await deps.repo.upsertCatalogRecord({ dataSourceId: endpoint.dataSourceId, dataSourceEndpointId: endpoint.id,
              externalId: record.externalId, title: record.title, description: record.description,
              keywords: record.keywords, format: record.format, serviceUri: record.serviceUri,
              downloadUrl: record.downloadUrl, bbox: record.bbox, metadata: toJsonValue(record),
              expiresAt: new Date(Date.now() + 86_400_000) });
          }
          url = page.next;
        }
        const status = url ? 'PARTIAL' : 'SUCCEEDED';
        await deps.repo.finishHarvest?.(endpoint.id, { status, recordCount: ids.size, pageCount, etag, lastModified,
          error: url ? 'Catalog page limit reached; coverage is not exhaustive' : undefined });
        return { cached: false, status, recordCount: ids.size };
      } catch (error) {
        await deps.repo.finishHarvest?.(endpoint.id, { status: 'FAILED', recordCount: ids.size, pageCount, error: String(error) });
        throw badGateway(`Data Hub harvest failed: ${(error as Error).message}`, 'datahub_harvest_failed');
      }
    },
  };
}
export type HarvestService = ReturnType<typeof createHarvestService>;
