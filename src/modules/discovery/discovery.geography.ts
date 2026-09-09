import { readFileSync } from 'node:fs';
import { asBbox, covers, intersects, type Bbox } from '../datahub/spatial.js';
import { array, string } from '../datahub/connectors/catalog.types.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { CandidateAssessment } from './discovery.assessment.js';
import { administrativeIndex, type PlaceIndex } from './discovery.aoi.js';

const crosswalk = JSON.parse(readFileSync(new URL('../../../assets/discovery/administrative-references.json', import.meta.url), 'utf8')) as {
  references: Array<{ uri: string; code: string; evidence: string }>;
};
const normalized = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/^(comune|provincia|regione) (di |del |della )?/u, '');
const uri = (value: string) => value.replace(/^http:/u, 'https:').replace('sws.geonames.org', 'www.geonames.org').replace(/\/$/u, '');
const lookups = new WeakMap<PlaceIndex, Map<string, string[]>>();
function referenceCodes(ref: string, data: PlaceIndex) {
  let cache = lookups.get(data);
  if (!cache) { cache = new Map(); lookups.set(data, cache); }
  if (cache.has(ref)) return cache.get(ref)!;
  const mapped = crosswalk.references.find((r) => uri(r.uri) === uri(ref));
  const name = normalized(ref);
  const level = /^(provincia|citta metropolitana)\b/u.test(ref.toLowerCase()) ? 'province'
    : /^regione\b/u.test(ref.toLowerCase()) ? 'region' : undefined;
  let matches = data.places.filter((p) => level ? normalized(p[level]) === name
    : p.code === (mapped?.code ?? ref) || normalized(p.name) === name);
  if (!level && matches.length !== 1) matches = data.places.filter((p) => normalized(p.region) === name
    || (/^\d{2}$/u.test(ref) && p.regionCode === ref) || (/^\d{3}$/u.test(ref) && p.provinceCode === ref));
  if (/^(italia|italy)$/u.test(name)) matches = data.places;
  const codes = matches.map((p) => p.code); cache.set(ref, codes); return codes;
}
export function assessGeography(metadata: Record<string, unknown>, bbox: Bbox | undefined, brief: DiscoveryBrief,
  authoritative: boolean, data: PlaceIndex = administrativeIndex()): Pick<CandidateAssessment, 'spatialStatus' | 'spatialEvidence'> {
  const evidence: NonNullable<CandidateAssessment['spatialEvidence']> = [];
  const codes = new Set<string>();
  for (const ref of array(metadata.administrativeReferences).map(string).filter((v): v is string => Boolean(v))) {
    const mapped = crosswalk.references.find((r) => uri(r.uri) === uri(ref));
    referenceCodes(ref, data).forEach((code) => codes.add(code));
    evidence.push({ kind: mapped ? 'curated_uri_crosswalk' : 'declared_administrative_reference', value: ref, source: mapped?.evidence });
  }
  const aoi = asBbox(brief.bbox);
  let status: CandidateAssessment['spatialStatus'] = bbox && aoi ? covers(bbox, aoi) ? 'covered' : intersects(bbox, aoi) ? 'partial' : 'incompatible' : 'unknown';
  if (bbox) evidence.push({ kind: 'dataset_envelope', value: 'Dataset envelope compared with requested AOI' });
  if (authoritative && codes.size) {
    const requested = brief.aoi?.code;
    const places = data.places.filter((p) => codes.has(p.code));
    const declared = requested ? codes.has(requested) : aoi && places.some((p) => covers(p.bbox, aoi));
    const overlap = aoi && places.some((p) => intersects(p.bbox, aoi));
    if (declared && status !== 'incompatible') status = 'covered';
    else if (!overlap) status = 'incompatible';
    else if (status === 'unknown') status = 'partial';
  }
  return { spatialStatus: status, spatialEvidence: evidence };
}
