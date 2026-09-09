import { readFileSync } from 'node:fs';
import { asBbox, intersects, type Bbox } from '../datahub/spatial.js';

export interface AdministrativePlace {
  code: string; name: string; aliases: string[];
  provinceCode: string; province: string; regionCode: string; region: string; bbox: Bbox;
}
export interface PlaceIndex { version: string; sourceUrl: string; sourceSha256: string; places: AdministrativePlace[] }
export interface AoiProvenance {
  kind: 'istat' | 'explicit_bbox' | 'map'; crs: 'EPSG:4326';
  code?: string; name?: string; province?: string; region?: string;
  version?: string; sourceUrl?: string; sourceSha256?: string;
}
export interface AoiHints {
  comune?: string; administrativeCode?: string; territory?: string; bbox?: number[];
  aoiSource?: 'explicit_bbox' | 'map';
}
let cached: PlaceIndex | undefined;
export function administrativeIndex() {
  return cached ??= JSON.parse(readFileSync(new URL('../../../assets/discovery/istat-2026.json', import.meta.url), 'utf8')) as PlaceIndex;
}
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function resolveAoi(intent: string, hints: AoiHints, data: PlaceIndex = administrativeIndex()) {
  const text = ` ${normalize(intent)} `;
  let matches = data.places.filter((p) => hints.administrativeCode ? p.code === hints.administrativeCode
    : [p.name, ...p.aliases].some((name) => hints.comune ? normalize(name) === normalize(hints.comune)
      : text.includes(` ${normalize(name)} `)));
  // Prefer the longest exact toponym (e.g. San Giovanni in ... over San Giovanni).
  if (!hints.administrativeCode && !hints.comune && matches.length) {
    const longest = Math.max(...matches.map((p) => normalize(p.name).length));
    matches = matches.filter((p) => normalize(p.name).length === longest);
  }
  const territory = hints.territory && normalize(hints.territory);
  if (territory) matches = matches.filter((p) => [p.region, p.province].some((v) => normalize(v) === territory));
  const bbox = asBbox(hints.bbox);
  const place = matches.length === 1 ? matches[0] : undefined;
  const conflict = Boolean(place && bbox && !intersects(place.bbox, bbox));
  const ambiguous = matches.length > 1;
  if (conflict || ambiguous || (hints.administrativeCode && !place) || (hints.comune && !place)) {
    return { conflict, ambiguous, choices: matches, bbox: undefined, provenance: undefined };
  }
  const provenance: AoiProvenance | undefined = bbox ? { kind: hints.aoiSource ?? 'explicit_bbox', crs: 'EPSG:4326' }
    : place ? { kind: 'istat', crs: 'EPSG:4326', code: place.code, name: place.name,
      province: place.province, region: place.region, version: data.version,
      sourceUrl: data.sourceUrl, sourceSha256: data.sourceSha256 } : undefined;
  return { bbox: bbox ?? place?.bbox, provenance, place, conflict, ambiguous, choices: matches };
}
