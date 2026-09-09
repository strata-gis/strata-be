import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { createCatalogQueryRepository } from './catalog-query.repository.js';
import { catalogQueryKey, type CatalogQueryInput, type CatalogPageRequest } from './catalog-query.types.js';
import { firstHarvestUrl, harvestPage } from './harvest.pages.js';
import { stacQuery } from './catalog-stac-query.js';
import { isAppError } from '../../core/errors.js';
import { array, object, string } from './connectors/catalog.types.js';

type Repository = ReturnType<typeof createCatalogQueryRepository>;
export function createCatalogQueryService(repo: Repository, fetcher?: typeof fetch) {
  return async (input: CatalogQueryInput & { sourceId: string; signal?: AbortSignal }) => {
    const key = catalogQueryKey(input);
    const token = randomUUID();
    const first = { url: firstHarvestUrl({ url: input.endpointUrl, protocol: input.protocol }, input.bbox, input.datasetQuery) };
    const deadline = Date.now() + 120_000;
    let claim = await repo.claimCatalogQuery(key, input, first, token);
    while (!claim.acquired && claim.state.status === 'RUNNING') {
      if (Date.now() >= deadline) throw new Error('Concurrent catalog query is still running');
      await pause(500, undefined, { signal: input.signal });
      claim = await repo.claimCatalogQuery(key, input, first, token);
    }
    const summary = (state: typeof claim.state, cached: boolean) => ({ queryKey: key, cached, scoped: true,
      status: state.status, recordCount: state.recordCount, pageCount: state.pageCount, error: state.error });
    if (!claim.acquired) return summary(claim.state, true);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, ...(input.signal ? [input.signal] : [])]);
    const heartbeat = setInterval(() => {
      void repo.renewCatalogQuery(key, token).then((r) => { if (!r.count) controller.abort(new Error('Catalog query lease lost')); })
        .catch((error) => controller.abort(error));
    }, 30_000);
    let request = claim.state.nextRequest as unknown as CatalogPageRequest | null;
    let state = claim.state;
    let collections = array(object(state.input).resolvedCollections).map(object);
    const visited = new Set<string>();
    try {
      if (input.protocol === 'STAC' && !state.pageCount && !fetcher && !input.endpointUrl.startsWith('local-test://')) {
        const selected = await stacQuery(input.endpointUrl, first, input.requirements ?? [], signal);
        request = selected.request ?? null;
        collections = selected.collections;
        await repo.prepareCatalogQuery(key, token, request, selected.collections);
      }
      for (let page = 0; request && page < 20; page++) {
        signal.throwIfAborted();
        const fingerprint = JSON.stringify(request);
        if (visited.has(fingerprint)) throw new Error('Catalog query pagination loop');
        visited.add(fingerprint);
        const result = await harvestPage(request.url, input.protocol, { endpointUrl: input.endpointUrl,
          method: request.method, body: request.body, signal, fetcher });
        const queue: CatalogPageRequest[] = [...(request.pending ?? [])];
        const continuation = result.nextRequest ?? (result.next ? { url: result.next } : undefined);
        if (continuation) queue.push(continuation);
        const head = queue.shift();
        const next = head ? { ...head, ...(queue.length ? { pending: queue } : {}) } : undefined;
        for (const record of result.records) {
          const collection = collections.find((c) => record.externalId.startsWith(`${c.id}:`));
          if (collection) {
            record.keywords.push(String(collection.title ?? collection.id));
            record.title = `${collection.title ?? collection.id} · ${record.title}`;
            record.license ??= string(collection.license);
          }
        }
        state = await repo.checkpointCatalogQuery(key, token, { sourceId: input.sourceId, endpointId: input.endpointId,
          records: result.records, next });
        request = next ?? null;
      }
      state = await repo.finishCatalogQuery(key, token, request ? 'PARTIAL' : 'SUCCEEDED', request ? 'Page limit reached; cursor saved' : undefined);
      return summary(state, false);
    } catch (error) {
      if (isAppError(error) && error.code === 'datahub_query_lease_lost') throw error;
      state = await repo.finishCatalogQuery(key, token, 'FAILED', String(error));
      return summary(state, false);
    } finally { clearInterval(heartbeat); controller.abort(); }
  };
}
