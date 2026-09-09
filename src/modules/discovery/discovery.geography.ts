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
export function assessGeography(metadata: Record<string, unknown>, bbox: Bbox | undefined, brief: DiscoveryBrief,
  authoritative: boolean, data: PlaceIndex = administrativeIndex()): Pick<CandidateAssessment, 'spatialStatus' | 'spatialEvidence'> {
  const evidence: NonNullable<CandidateAssessment['spatialEvidence']> = [];
  const codes = new Set<string>();
  for (const ref of array(metadata.administrativeReferences).map(string).filter((v): v is string => Boolean(v))) {
    const mapped = crosswalk.references.find((r) => uri(r.uri) === uri(ref));
    const matches = data.places.filter((p) => p.code === (mapped?.code ?? ref) || normalized(p.name) === normalized(ref));
    if (matches.length === 1) codes.add(matches[0]!.code);
    else {
      const region = data.places.filter((p) => normalized(p.region) === normalized(ref));
      region.forEach((p) => codes.add(p.code));
    }
    evidence.push({ kind: mapped ? 'curated_uri_crosswalk' : 'declared_administrative_reference', value: ref, source: mapped?.evidence });
  }
  const aoi = asBbox(brief.bbox);
  let status: CandidateAssessment['spatialStatus'] = bbox && aoi ? covers(bbox, aoi) ? 'covered' : intersects(bbox, aoi) ? 'partial' : 'incompatible' : 'unknown';
  if (bbox) evidence.push({ kind: 'dataset_envelope', value: 'Dataset envelope compared with requested AOI' });
  if (authoritative && codes.size) {
    const requested = brief.aoi?.code;
    const declared = requested ? codes.has(requested) : aoi && [...codes].some((code) => covers(data.places.find((p) => p.code === code)!.bbox, aoi));
    const overlap = aoi && [...codes].some((code) => intersects(data.places.find((p) => p.code === code)!.bbox, aoi));
    if (declared && status !== 'incompatible') status = 'covered';
    else if (!overlap) status = 'incompatible';
    else if (status === 'unknown') status = 'partial';
  }
  return { spatialStatus: status, spatialEvidence: evidence };
}
