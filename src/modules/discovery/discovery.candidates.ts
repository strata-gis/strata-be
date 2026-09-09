import { createHash } from 'node:crypto';
import { asBbox, covers } from '../datahub/spatial.js';
import { array, object, string, distribution, type Distribution } from '../datahub/connectors/catalog.types.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryProfile } from './discovery.profiles.js';
import { matchThemes } from './discovery.themes.js';
import { assessGeography } from './discovery.geography.js';
import { conflictingTerritorialHint } from './discovery.territory-hints.js';
import { eligibleRequirements, type CandidateAssessment } from './discovery.assessment.js';

export interface CandidateCheck { id: string; passed: boolean | null; reason: string; level: 'L0' | 'L1' | 'L2'; evidence?: string }
export interface CandidateSource {
  id: string; name: string; trustLevel: string; license: string; attribution: string;
  endpoints: Array<{ id: string; url: string; protocol: string }>;
  catalogRecords: Array<{ id: string; externalId: string; title: string; description?: string | null;
    keywords: string[]; metadata?: unknown; bbox?: unknown; dataSourceEndpointId?: string | null;
    format?: string | null; serviceUri?: string | null; downloadUrl?: string | null; expiresAt?: Date | null; harvestedAt: Date }>;
}
export interface DiscoveryCandidate extends CandidateAssessment {
  key: string; datasetId: string; title: string; sourceId?: string; sourceName: string;
  origin: 'registry' | 'web'; distribution: Distribution; license?: string; attribution?: string;
  publisher?: { name?: string; identifier?: string };
  bbox?: number[]; publishedAt?: string; resolutionMeters?: number; requirements: string[];
  modes: Array<'file' | 'service' | 'reference'>; checks: CandidateCheck[]; rank: number; reasons: string[];
  estimatedBytes?: number; maxCredits: number; trustLevel: string; retrievedAt: string;
}
export const stableId = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
export function licenseKnown(value?: string | null) {
  return Boolean(value && /\b(cc[ -]?by|cc0|iodl|odbl|etalab|public domain|copernicus|cc[ -]?by[ -]?sa)\b/iu.test(value));
}
export function registryCandidates(sources: CandidateSource[],
  brief: DiscoveryBrief, profile: DiscoveryProfile, creditsPerMib: number): DiscoveryCandidate[] {
  const result: DiscoveryCandidate[] = [];
  for (const source of sources) for (const record of [...source.catalogRecords, ...directRecords(source)]) {
    const metadata = object(record.metadata);
    const endpoint = source.endpoints.find((e) => e.id === record.dataSourceEndpointId);
    const distributions = array(metadata.distributions).map(object) as unknown as Distribution[];
    if (!distributions.length && endpoint?.protocol === 'WFS') distributions.push({ id: record.externalId,
      url: record.serviceUri ?? endpoint.url, protocol: 'WFS', typeName: record.externalId, format: 'geojson' });
    if (!distributions.length) {
      const d = distribution(record.downloadUrl ?? record.serviceUri, record.format);
      if (d) distributions.push(d);
    }
    if (!distributions.length && endpoint) distributions.push({ id: record.externalId, url: endpoint.url, protocol: 'REFERENCE' });
    for (const d of distributions) {
      if (!d.url || !['WFS', 'WMS', 'HTTP', 'REFERENCE'].includes(d.protocol)) continue;
      const title = distributions.length > 1 ? `${record.title} · ${d.id}` : record.title;
      // Incidental mentions in a map description are not evidence of a thematic dataset.
      const requirements = matchThemes([record.title, ...record.keywords, d.id].join(' '), [...profile.required, ...profile.complementary], record.title);
      if (!requirements.length || (brief.layerTypes.length && !requirements.some((r) => brief.layerTypes.includes(r)))) continue;
      const bbox = asBbox(record.bbox ?? metadata.bbox);
      const license = string(metadata.license) ?? source.license;
      const trusted = ['OFFICIAL', 'CURATED'].includes(source.trustLevel);
      const fresh = !record.expiresAt || record.expiresAt > new Date();
      const geography = assessGeography(metadata, bbox, brief, trusted);
      const territorialHint = geography.spatialStatus === 'unknown' ? conflictingTerritorialHint(metadata, record.title, brief) : undefined;
      if (territorialHint) geography.spatialEvidence?.push({ kind: 'conflicting_territorial_hint', value: territorialHint });
      const period = object(metadata.observationPeriod);
      const datasetId = stableId(string(metadata.datasetUri) ?? `${source.id}|${record.dataSourceEndpointId ?? ''}|${record.externalId}`);
      result.push({ key: stableId(`${datasetId}|${d.url}|${d.id}`), datasetId, title, sourceId: source.id,
        sourceName: source.name, origin: 'registry', distribution: d, license, attribution: source.attribution,
        publisher: { name: string(object(metadata.publisher).name), identifier: string(object(metadata.publisher).identifier) },
        bbox, ...geography, observationPeriod: { start: string(period.start), end: string(period.end) },
        metadataUpdatedAt: string(metadata.metadataUpdatedAt ?? metadata.updatedAt), publishedAt: string(period.end ?? period.start), resolutionMeters: typeof metadata.resolutionMeters === 'number' ? metadata.resolutionMeters : undefined,
        requirements, modes: ['reference'], checks: [
          { id: 'publisher', passed: trusted, level: 'L1', reason: trusted ? 'Curated publisher and catalog endpoint' : 'Publisher requires review', evidence: endpoint?.url },
          { id: 'license', passed: licenseKnown(license), level: 'L0', reason: licenseKnown(license) ? license : 'License requires verification' },
          { id: 'coverage', passed: geography.spatialStatus === 'unknown' ? null : geography.spatialStatus === 'covered', level: 'L0', reason: `Dataset geography: ${geography.spatialStatus}` },
          ...(territorialHint ? [{ id: 'territory_review', passed: false, level: 'L2' as const,
            reason: 'A municipal title or publisher conflicts with the AOI; authoritative dataset coverage must resolve this hint', evidence: territorialHint }] : []),
          { id: 'freshness', passed: fresh, level: 'L0', reason: fresh ? 'Catalog cache valid' : 'Metadata expired' },
          { id: 'protocol', passed: null, level: 'L0', reason: 'Distribution not checked yet', evidence: d.url },
        ], rank: 0, reasons: [], estimatedBytes: d.estimatedBytes,
        maxCredits: ['WFS', 'HTTP'].includes(d.protocol) ? Math.ceil((d.estimatedBytes ?? 2_147_483_648) / 1_048_576) * creditsPerMib : 0,
        trustLevel: source.trustLevel, retrievedAt: record.harvestedAt.toISOString() });
    }
  }
  return [...new Map(result.map((c) => [c.key, c])).values()];
}
function directRecords(source: CandidateSource): CandidateSource['catalogRecords'] {
  return source.endpoints.filter((e) => e.protocol === 'HTTP' && !source.catalogRecords.some((r) => r.dataSourceEndpointId === e.id))
    .flatMap((endpoint) => {
      const d = distribution(endpoint.url);
      return d?.protocol === 'HTTP' ? [{ id: endpoint.id, externalId: endpoint.url, title: source.name,
        keywords: [], dataSourceEndpointId: endpoint.id, harvestedAt: new Date(), metadata: { distributions: [d] } }] : [];
    });
}
export function compareCandidates(a: DiscoveryCandidate, b: DiscoveryCandidate) {
  return b.rank - a.rank || ((Date.parse(b.publishedAt ?? '') || 0) - (Date.parse(a.publishedAt ?? '') || 0)) || a.key.localeCompare(b.key);
}
export function rankCandidate(candidate: DiscoveryCandidate, profile: DiscoveryProfile) {
  const passed = (id: string) => candidate.checks.find((c) => c.id === id)?.passed === true;
  const requirements = candidate.requirements.filter((r) => profile.required.includes(r)).length;
  const timestamp = Date.parse(candidate.publishedAt ?? '');
  const recent = Number.isFinite(timestamp) ? Math.max(0, 20 - Math.floor(Math.max(0, Date.now() - timestamp) / 31_536_000_000)) : 0;
  const verifiedRequirements = profile.required.filter((r) => eligibleRequirements(candidate, 'file').includes(r)
    || eligibleRequirements(candidate, 'service').includes(r)).length;
  const availableProtocol = candidate.distribution.protocol !== 'REFERENCE' && !candidate.distribution.access
    && (candidate.distribution.protocol === 'HTTP' || Boolean(candidate.distribution.typeName))
    && (!candidate.verificationPolicy || candidate.modes.some((mode) => mode !== 'reference'));
  const identifiedContent = candidate.content?.status === 'identified' && candidate.modes.some((mode) => mode !== 'reference');
  const formatHint = /geojson|gpkg|shp|geotiff/iu.test(`${candidate.distribution.format ?? ''} ${candidate.distribution.url}`) ? 25 : 0;
  candidate.rank = (candidate.spatialStatus === 'incompatible' ? -1_000_000 : 0) + verifiedRequirements * 100_000 + (availableProtocol ? 20_000 : 0) + requirements * 1000 + (passed('coverage') ? 10_000 : 0)
    + (identifiedContent ? 100 : 0) + recent + formatHint + (candidate.trustLevel === 'OFFICIAL' ? 30 : 10) - Math.min(candidate.maxCredits, 20);
  candidate.reasons = [`${requirements} required themes matched`, passed('coverage') ? 'AOI covered' : 'Coverage incomplete or unknown',
    Number.isFinite(timestamp) ? `Observation date: ${candidate.publishedAt}` : 'Date unavailable',
    candidate.resolutionMeters ? `Declared resolution: ${candidate.resolutionMeters} m; suitability not assessed` : 'Resolution unavailable',
    verifiedRequirements ? `${verifiedRequirements} required themes verified with AOI coverage` : 'Verification gaps remain',
    identifiedContent ? 'Acquirable content identified before cost comparison' : 'Acquirable content not identified'];
  return candidate;
}
export function coverageFor(profile: DiscoveryProfile, candidates: DiscoveryCandidate[]) {
  const covered = profile.required.filter((requirement) => candidates.some((candidate) =>
    eligibleRequirements(candidate, 'file').includes(requirement) || eligibleRequirements(candidate, 'service').includes(requirement)));
  const missing = profile.required.filter((r) => !covered.includes(r));
  return { complete: missing.length === 0, covered, missing, required: profile.required, complementary: profile.complementary };
}
