import { shortlist, distributionIdentity, MAX_VERIFICATIONS, PREVIEW_CANDIDATES } from './discovery.shortlist.js';
import { discoverySearchTerms, discoveryCatalogQuery } from './discovery.search-terms.js';
import { publicDestination } from '../../core/public-http.js';
import { publicHttpMetrics, withPublicHttpMetrics } from '../../core/public-http-metrics.js';
import { isAppError } from '../../core/errors.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import type { DiscoveryPriceSnapshot } from './discovery.requests.repository.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';
import { registryCandidates, rankCandidate, coverageFor, compareCandidates, type DiscoveryCandidate } from './discovery.candidates.js';
import { createCandidateVerifier } from './discovery.verify.js';
import { candidatesFromWeb } from './discovery.web-candidates.js';
import { object } from '../datahub/connectors/catalog.types.js';

const labels: Record<string, string> = { boundary: 'confini amministrativi', public_green: 'verde pubblico', trees: 'censimento arboreo',
  ortho: 'ortofoto', land_cover: 'uso suolo impermeabilità', canopy: 'copertura arborea', optical: 'immagini ottiche',
  thermal: 'immagini termiche temperatura superficiale', population: 'popolazione', constraints: 'vincoli',
  protected: 'aree protette', forest: 'carta forestale', cadastre: 'catasto', basemap: 'carta tecnica' };
export function createDiscoveryHarness(deps: DiscoveryDeps) {
  return async (planId: string, stepId: string, token: string) => withPublicHttpMetrics(async () => {
    const plan = await deps.repo.findPlan(planId);
    if (!plan) return;
    const brief = plan.brief as unknown as DiscoveryBrief;
    const profile = plan.profile as unknown as DiscoveryProfile;
    const datasetTerms = discoverySearchTerms(profile);
    const datasetQuery = discoveryCatalogQuery(datasetTerms);
    const prices = plan.prices as unknown as DiscoveryPriceSnapshot;
    // A large registry must not exhaust the shared verification budget before gap-directed fallback.
    const webReserve = deps.webSearchProvider && deps.webFetchProvider
      && plan.budgetCredits >= prices.catalog_search + prices.web_search + prices.web_fetch ? 24 : 0;
    const registryVerificationLimit = MAX_VERIFICATIONS - webReserve;
    const controller = new AbortController();
    const monitor = setInterval(() => {
      void deps.repo.findPlan(planId).then((current) => {
        if (current?.cancelRequested || (current?.deadline && current.deadline < new Date())) controller.abort(new Error('Research cancelled or expired'));
      }).catch(() => undefined);
    }, 3000);
    const candidates = new Map<string, DiscoveryCandidate>(plan.candidates.map((row) => [row.key, row.data as unknown as DiscoveryCandidate]));
    async function operation<T>(key: string, kind: string, cost: number, input: unknown, work: () => Promise<T>): Promise<T> {
      controller.signal.throwIfAborted();
      const op = await deps.repo.beginPlanOperation(planId, stepId, token, key, kind, input, cost);
      if (op.status === 'SUCCEEDED') return op.output as unknown as T;
      if (op.status === 'FAILED') throw new Error(op.error ?? 'Previous operation failed');
      try { const value = await work(); await deps.repo.finishOperation(op.id, value, { id: stepId, token }); return value; }
      catch (error) { await deps.repo.finishOperation(op.id, null, { id: stepId, token }, String(error)); throw error; }
    }
    const verifier = createCandidateVerifier({ localTest: deps.localTest, signal: controller.signal,
      reserve: (key, bytes) => deps.repo.reserveProbeBytes(planId, key, bytes, { id: stepId, token }) });
    async function add(items: DiscoveryCandidate[], key: string) {
      const verified = await operation(key, 'verification', 0, { candidates: items.map((c) => c.key) }, async () => {
        const results: DiscoveryCandidate[] = [];
        // Bounded batches; the HTTP layer additionally enforces two requests per host.
        for (let i = 0; i < items.length; i += 4) results.push(...await Promise.all(items.slice(i, i + 4).map(verifier)));
        return results.map((c) => {
          c.maxCredits = c.modes.includes('file') ? Math.ceil((c.estimatedBytes ?? 2_147_483_648) / 1_048_576) * prices.datahub_extract : 0;
          return rankCandidate(c, profile);
        });
      });
      for (const candidate of verified) candidates.set(candidate.key, candidate);
      await deps.repo.saveCandidates(planId, verified, { id: stepId, token });
    }
    const diagnostics = { catalogRecords: 0, matched: 0, incompatible: 0, duplicates: 0, verified: 0, usable: 0,
      webQueries: 0, webPages: 0, registryVerificationLimit, stopReason: 'completed',
      verificationLimitReached: false, catalogsIncomplete: false, exclusions: [] as Array<{ key: string; stage: string; reason: string }>,
      excludedEndpoints: [] as Array<{ sourceId: string; endpointId: string; url: string; reason: string }>,
      harvests: [] as Array<{ endpointId: string; result?: unknown; error?: string }> };
    let error: string | undefined;
    try {
      await operation('registry', 'registry', prices.catalog_search, {}, async () => {
        const sources = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
          bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true, sourcesOnly: true });
        return sources.map((source) => ({ id: source.id, endpoints: source.endpoints }));
      });
      const sources = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
        bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true, sourcesOnly: true });
      const publishers = await deps.dataHubRepo.listSources();
      diagnostics.excludedEndpoints = publishers.filter((s) => sources.some((selected) => selected.id === s.id))
        .flatMap((s) => s.endpoints.filter((e) => e.healthReason || e.healthStatus === 'UNAVAILABLE').map((e) => ({
          sourceId: s.id, endpointId: e.id, url: e.url, reason: e.healthReason ?? 'Endpoint unavailable' })));
      const endpoints = sources.flatMap((source) => source.endpoints).filter((endpoint) => ['WFS', 'WMS', 'CSW', 'CKAN', 'STAC'].includes(endpoint.protocol));
      for (let offset = 0; offset < endpoints.length; offset += 4) await Promise.all(endpoints.slice(offset, offset + 4).map(async (endpoint) => {
        await operation(`harvest:${endpoint.id}`, 'harvest', 0, { endpointId: endpoint.id },
          () => deps.harvestService!.processHarvest({ endpointId: endpoint.id, bbox: brief.bbox, datasetQuery, signal: controller.signal,
            scope: { userId: plan.userId, workspaceId: plan.workspaceId, profileId: profile.id, profileVersion: profile.version, requirements: profile.required } })).then((result) => {
            diagnostics.harvests.push({ endpointId: endpoint.id, result });
            if (result.status !== 'SUCCEEDED') diagnostics.catalogsIncomplete = true;
          }).catch((e) => {
            diagnostics.harvests.push({ endpointId: endpoint.id, error: String(e) }); diagnostics.catalogsIncomplete = true;
            if (isAppError(e) && ['discovery_stopped', 'discovery_lease_lost'].includes(e.code)) throw e;
          });
      }));
      const fresh = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
        bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true, datasetTerms,
        scopedEndpointIds: endpoints.filter((e) => ['CKAN', 'STAC'].includes(e.protocol)).map((e) => e.id),
        queryKeys: diagnostics.harvests.map((h) => object(h.result).queryKey).filter((k): k is string => typeof k === 'string') });
      const ranked = registryCandidates(fresh, brief, profile, prices.datahub_extract).map((c) => rankCandidate(c, profile))
        .sort(compareCandidates);
      diagnostics.catalogsIncomplete ||= fresh.some((source) => 'catalogTruncated' in source && source.catalogTruncated === true);
      diagnostics.catalogRecords = fresh.reduce((n, source) => n + source.catalogRecords.length, 0);
      diagnostics.matched = ranked.length;
      const identities = new Set<string>();
      const pending = ranked.filter((candidate) => {
        if (candidate.spatialStatus === 'incompatible' || candidate.checks.some((c) => c.id === 'territory_review' && c.passed === false)) {
          diagnostics.incompatible++; diagnostics.exclusions.push({ key: candidate.key, stage: 'territory', reason: candidate.spatialStatus === 'incompatible'
            ? 'Explicitly incompatible dataset coverage' : 'Conflicting territorial hint requires L2 review' }); return false;
        }
        const identity = distributionIdentity(candidate);
        if (identities.has(identity)) { diagnostics.duplicates++; diagnostics.exclusions.push({ key: candidate.key, stage: 'deduplication', reason: 'Equivalent distribution' }); return false; }
        identities.add(identity); return true;
      });
      while (pending.length && diagnostics.verified < registryVerificationLimit) {
        const batch = shortlist(pending, profile, Math.min(PREVIEW_CANDIDATES, registryVerificationLimit - diagnostics.verified));
        if (!batch.length) break;
        await add(batch, `verify:registry:${diagnostics.verified}`);
        diagnostics.verified += batch.length;
        for (const candidate of batch) pending.splice(pending.findIndex((c) => c.key === candidate.key), 1);
        diagnostics.usable = [...candidates.values()].filter((c) => c.modes.some((m) => m !== 'reference')).length;
        const missing = coverageFor(profile, shortlist([...candidates.values()], profile)).missing;
        if (diagnostics.usable >= PREVIEW_CANDIDATES && !pending.some((c) => c.requirements.some((r) => missing.includes(r)))) break;
      }
      diagnostics.verificationLimitReached = pending.length > 0 && diagnostics.verified >= registryVerificationLimit;
      if (diagnostics.verificationLimitReached) diagnostics.stopReason = 'verification_limit';
      diagnostics.exclusions.push(...pending.map((c) => ({ key: c.key, stage: 'limit', reason: 'Not inspected within preview or verification limits' })));
      diagnostics.exclusions.push(...[...candidates.values()].filter((c) => c.modes.every((m) => m === 'reference'))
        .map((c) => ({ key: c.key, stage: 'verification', reason: c.content?.reason ?? 'Verification checks incomplete' })));
      const visited = new Set<string>();
      let queries = 0;
      let pages = 0;
      for (let pass = 0; pass < 3 && queries < 4 && pages < 4; pass++) {
        const coverage = coverageFor(profile, shortlist([...candidates.values()], profile));
        if (coverage.complete) break;
        if (!deps.webSearchProvider || !deps.webFetchProvider) { diagnostics.stopReason = 'web_provider_unavailable'; break; }
        for (const gap of coverage.missing) {
          if (queries >= 4 || pages >= 4 || diagnostics.verified >= MAX_VERIFICATIONS) break;
          const query = `${brief.comune ?? brief.territory ?? ''} ${labels[gap] ?? gap} ${['geoportale WFS WMS dati aperti', 'open data download GIS', 'catalogo nazionale europeo'][pass]}`;
          const result = await operation(`web:query:${queries}`, 'web_search', prices.web_search, { query },
            () => deps.webSearchProvider!.search({ query, limit: 6 }));
          queries++; diagnostics.webQueries = queries;
          for (const item of result.items.filter((i) => /^https?:\/\//u.test(i.url) && !visited.has(i.url))) {
          if (pages >= 4 || diagnostics.verified >= MAX_VERIFICATIONS) break;
          visited.add(item.url);
          const pageIndex = pages++;
          const discovered = await operation(`web:page:${pageIndex}`, 'web_fetch', prices.web_fetch, { url: item.url }, async () => {
            if (!deps.localTest) await publicDestination(item.url, controller.signal);
            const page = await deps.webFetchProvider!.fetchPage({ url: item.url, signal: controller.signal });
            return candidatesFromWeb(item, page, publishers, brief, profile, prices.datahub_extract, { signal: controller.signal });
          }).catch((e) => {
            if (isAppError(e)) throw e;
            return [] as DiscoveryCandidate[];
          });
          diagnostics.webPages = pages;
          const unique = discovered.filter((c) => {
            const id = distributionIdentity(c);
            if (identities.has(id) || c.spatialStatus === 'incompatible') return false;
            identities.add(id); return true;
          });
          const batch = shortlist(unique.map((c) => rankCandidate(c, profile)), profile, Math.max(0, Math.min(6, MAX_VERIFICATIONS - diagnostics.verified)));
          await add(batch, `verify:web:${pageIndex}`); diagnostics.verified += batch.length;
          if (!coverageFor(profile, shortlist([...candidates.values()], profile)).missing.includes(gap)) break;
          }
        }
      }
      if (queries >= 4 || pages >= 4) diagnostics.stopReason = 'web_limits';
    } catch (e) {
      // Budget exhaustion produces a useful partial preview. Lost leases must never publish terminal state.
      clearInterval(monitor);
      if (isAppError(e) && e.code === 'discovery_lease_lost') throw e;
      diagnostics.stopReason = isAppError(e) ? e.code : 'operation_failed';
      if (!(isAppError(e) && ['discovery_budget_exhausted', 'discovery_stopped'].includes(e.code))) error = String(e);
    }
    clearInterval(monitor);
    const coverage = coverageFor(profile, shortlist([...candidates.values()], profile));
    await deps.repo.finishPlan(planId, coverage, error, { id: stepId, token }, { ...diagnostics, http: publicHttpMetrics.getStore(),
      probeBytesRead: [...candidates.values()].reduce((n, c) => n + (c.content?.bytesRead ?? 0), 0) });
  });
}
