import { discoverySearchTerms } from './discovery.search-terms.js';
import { publicDestination } from '../../core/public-http.js';
import { isAppError } from '../../core/errors.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import type { DiscoveryPriceSnapshot } from './discovery.requests.repository.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';
import { registryCandidates, rankCandidate, coverageFor, compareCandidates, type DiscoveryCandidate } from './discovery.candidates.js';
import { createCandidateVerifier } from './discovery.verify.js';
import { candidatesFromWeb } from './discovery.web-candidates.js';

const labels: Record<string, string> = { boundary: 'confini amministrativi', public_green: 'verde pubblico', trees: 'censimento arboreo',
  ortho: 'ortofoto', land_cover: 'uso suolo impermeabilità', canopy: 'copertura arborea', optical: 'immagini ottiche',
  thermal: 'immagini termiche temperatura superficiale', population: 'popolazione', constraints: 'vincoli',
  protected: 'aree protette', forest: 'carta forestale', cadastre: 'catasto', basemap: 'carta tecnica' };
export function createDiscoveryHarness(deps: DiscoveryDeps) {
  return async (planId: string, stepId: string, token: string) => {
    const plan = await deps.repo.findPlan(planId);
    if (!plan) return;
    const brief = plan.brief as unknown as DiscoveryBrief;
    const profile = plan.profile as unknown as DiscoveryProfile;
    const datasetTerms = discoverySearchTerms(profile);
    const datasetQuery = `title:(${datasetTerms.map((term) => `"${term}"`).join(' OR ')})`;
    const prices = plan.prices as unknown as DiscoveryPriceSnapshot;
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
    let error: string | undefined;
    try {
      await operation('registry', 'registry', prices.catalog_search, {}, async () => {
        const sources = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
          bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true });
        return sources.map((source) => ({ id: source.id, endpoints: source.endpoints }));
      });
      const sources = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
        bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true });
      const endpoints = sources.flatMap((source) => source.endpoints).filter((endpoint) => ['WFS', 'WMS', 'CSW', 'CKAN', 'STAC'].includes(endpoint.protocol));
      for (let offset = 0; offset < endpoints.length; offset += 4) await Promise.all(endpoints.slice(offset, offset + 4).map(async (endpoint) => {
        await operation(`harvest:${endpoint.id}`, 'harvest', 0, { endpointId: endpoint.id },
          () => deps.harvestService!.processHarvest({ endpointId: endpoint.id, bbox: brief.bbox, datasetQuery, signal: controller.signal })).catch((e) => {
            if (isAppError(e) && ['discovery_stopped', 'discovery_lease_lost'].includes(e.code)) throw e;
          });
      }));
      const fresh = await deps.dataHubRepo.findSourceMatches('', 100, { territory: brief.territory,
        bbox: brief.bbox, trustedOnly: brief.trustedOnly, discovery: true, datasetTerms });
      const ranked = registryCandidates(fresh, brief, profile, prices.datahub_extract).map((c) => rankCandidate(c, profile))
        .sort(compareCandidates);
      const balanced = new Map<string, DiscoveryCandidate>();
      for (const requirement of profile.required) for (const candidate of ranked.filter((c) => c.requirements.includes(requirement)).slice(0, 4)) balanced.set(candidate.key, candidate);
      for (const candidate of ranked) { if (balanced.size >= 48) break; balanced.set(candidate.key, candidate); }
      await add([...balanced.values()], 'verify:registry');
      const publishers = await deps.dataHubRepo.listSources();
      const visited = new Set<string>();
      let queries = 0;
      let pages = 0;
      for (let pass = 0; pass < 3 && queries < 4 && pages < 4; pass++) {
        const coverage = coverageFor(profile, [...candidates.values()]);
        if (coverage.complete || !deps.webSearchProvider || !deps.webFetchProvider) break;
        for (const gap of coverage.missing) {
          if (queries >= 4 || pages >= 4) break;
          const query = `${brief.comune ?? brief.territory ?? ''} ${labels[gap] ?? gap} ${['geoportale WFS WMS dati aperti', 'open data download GIS', 'catalogo nazionale europeo'][pass]}`;
          const result = await operation(`web:query:${queries++}`, 'web_search', prices.web_search, { query },
            () => deps.webSearchProvider!.search({ query, limit: 3 }));
          const item = result.items.find((i) => /^https?:\/\//u.test(i.url) && !visited.has(i.url));
          if (!item) continue;
          visited.add(item.url);
          const pageIndex = pages++;
          const discovered = await operation(`web:page:${pageIndex}`, 'web_fetch', prices.web_fetch, { url: item.url }, async () => {
            if (!deps.localTest) await publicDestination(item.url, controller.signal);
            const page = await deps.webFetchProvider!.fetchPage({ url: item.url, signal: controller.signal });
            return candidatesFromWeb(item, page, publishers, brief, profile, prices.datahub_extract);
          }).catch((e) => {
            if (isAppError(e)) throw e;
            return [] as DiscoveryCandidate[];
          });
          await add(discovered.slice(0, 24), `verify:web:${pageIndex}`);
        }
      }
    } catch (e) {
      // Budget exhaustion produces a useful partial preview. Lost leases must never publish terminal state.
      clearInterval(monitor);
      if (isAppError(e) && e.code === 'discovery_lease_lost') throw e;
      if (!(isAppError(e) && ['discovery_budget_exhausted', 'discovery_stopped'].includes(e.code))) error = String(e);
    }
    clearInterval(monitor);
    const coverage = coverageFor(profile, [...candidates.values()]);
    await deps.repo.finishPlan(planId, coverage, error, { id: stepId, token });
  };
}
