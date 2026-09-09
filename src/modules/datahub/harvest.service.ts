import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { badGateway, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { DataHubRepository } from './datahub.repository.js';
import { firstHarvestUrl, harvestPage } from './harvest.pages.js';
import { asBbox } from './spatial.js';
import { createCatalogQueryService } from './catalog-query.service.js';
import type { CatalogQueryScope } from './catalog-query.types.js';
import type { createCatalogQueryRepository } from './catalog-query.repository.js';

const HARVESTABLE = new Set(['CSW', 'CKAN', 'STAC', 'WFS', 'WMS']);
export function createHarvestService(deps: {
  repo: Pick<DataHubRepository, 'findHarvestableEndpoint' | 'upsertCatalogRecord'>
    & Partial<Pick<DataHubRepository, 'findHarvest' | 'claimHarvest' | 'checkpointHarvest' | 'finishHarvest' | 'refreshHarvestRecords'>>;
    queryRepo?: ReturnType<typeof createCatalogQueryRepository>;
  taskQueue?: TaskQueue;
  fetcher?: typeof fetch;
}) {
  async function claim(endpointId: string, token: string, signal?: AbortSignal) {
    const deadline = Date.now() + 15 * 60_000;
    while (true) {
      signal?.throwIfAborted();
      const acquired = await deps.repo.claimHarvest?.(endpointId, token);
      const state = await deps.repo.findHarvest?.(endpointId);
      if (acquired?.count !== 0) return { acquired: true, state };
      if (state?.status !== 'RUNNING') return { acquired: false, state };
      if (Date.now() >= deadline) throw new Error('Catalog harvest still running; retry after its lease expires');
      // A concurrent cold harvest must close before discovery reads its records.
      await pause(1000, undefined, { signal });
    }
  }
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
    async processHarvest(task: { endpointId: string; query?: string; datasetQuery?: string; bbox?: number[]; signal?: AbortSignal; scope?: CatalogQueryScope }) {
      const endpoint = await deps.repo.findHarvestableEndpoint(task.endpointId);
      if (!endpoint) throw notFound('Harvestable endpoint not found', 'datahub_endpoint_not_found');
      const bbox = asBbox(task.bbox);
      if (task.scope && deps.queryRepo && ['CKAN', 'STAC'].includes(endpoint.protocol)) return createCatalogQueryService(deps.queryRepo, deps.fetcher)({
        ...task.scope, endpointId: endpoint.id, sourceId: endpoint.dataSourceId, endpointUrl: endpoint.url,
        endpointVersion: endpoint.version, protocol: endpoint.protocol, bbox, datasetQuery: task.datasetQuery, signal: task.signal });
      // An AOI or thematic query is recorded in the user's plan, never as a complete shared harvest.
      const scoped = (endpoint.protocol === 'STAC' && Boolean(bbox)) || (endpoint.protocol === 'CKAN' && Boolean(task.datasetQuery));
      const token = randomUUID();
      const lease = scoped ? { acquired: true, state: undefined } : await claim(endpoint.id, token, task.signal);
      const previous = lease.state;
      if (!lease.acquired) return { cached: true, status: previous?.status ?? 'RUNNING' };
      let pageCount = previous?.nextUrl ? previous.pageCount : 0;
      let recordCount = previous?.nextUrl ? previous.recordCount : 0;
      let url: string | undefined = previous?.nextUrl ?? firstHarvestUrl(endpoint, bbox, task.datasetQuery);
      const seen = new Set<string>();
      const ids = new Set<string>();
      let etag: string | undefined;
      let lastModified: string | undefined;
      try {
        for (let batchPage = 0; url && batchPage < 20; batchPage++) {
          task.signal?.throwIfAborted();
          if (seen.has(url)) throw new Error('Catalog pagination loop');
          seen.add(url);
          const conditional = ['WFS', 'WMS'].includes(endpoint.protocol);
          const page = await harvestPage(url, endpoint.protocol, { endpointUrl: endpoint.url, fetcher: deps.fetcher, signal: task.signal,
            etag: conditional ? previous?.etag : undefined, lastModified: conditional ? previous?.lastModified : undefined });
          pageCount++;
          if (page.notModified) {
            await deps.repo.refreshHarvestRecords?.(endpoint.id);
            await deps.repo.finishHarvest?.(endpoint.id, { token, status: 'SUCCEEDED', pageCount, nextUrl: null,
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
            recordCount++;
          }
          url = page.next;
          if (page.nextRequest?.method === 'POST') throw new Error('POST catalog pagination requires a scoped query');
          if (!scoped) {
            const saved = await deps.repo.checkpointHarvest?.(endpoint.id, token, { nextUrl: url ?? null, pageCount, recordCount });
            if (saved?.count === 0) throw new Error('Catalog harvest lease lost');
          }
        }
        const status = url ? 'PARTIAL' : 'SUCCEEDED';
        if (!scoped) await deps.repo.finishHarvest?.(endpoint.id, { token, status, recordCount, pageCount, etag, lastModified,
          nextUrl: url ?? null, error: url ? 'Catalog page limit reached; next refresh resumes the cursor' : undefined });
        return { cached: false, status, recordCount, scoped, bbox };
      } catch (error) {
        if (!scoped) await deps.repo.finishHarvest?.(endpoint.id, { token, status: 'FAILED', recordCount, pageCount,
          nextUrl: url ?? null, error: String(error) });
        throw badGateway(`Data Hub harvest failed: ${(error as Error).message}`, 'datahub_harvest_failed');
      }
    },
  };
}
export type HarvestService = ReturnType<typeof createHarvestService>;
