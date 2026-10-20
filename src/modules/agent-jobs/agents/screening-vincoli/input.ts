import { readFileSync } from 'node:fs';
import { Type } from 'typebox';
import { badRequest } from '../../../../core/errors.js';
import { administrativeIndex, type PlaceIndex } from '../../../discovery/discovery.aoi.js';
import { asBbox, type Bbox } from '../../../datahub/spatial.js';
import { measureBbox } from '../demo-area-report/measure.js';
import type { ScreeningPack } from './pack.js';

export const ScreeningInput = Type.Object({
  comune: Type.Optional(Type.String({ minLength: 2, maxLength: 80, description: 'Municipality name or 6-digit ISTAT code' })),
  foglio: Type.Optional(Type.String({ pattern: '^[0-9]{1,4}[A-Za-z]?$' })),
  particella: Type.Optional(Type.String({ pattern: '^[0-9A-Za-z]{1,12}$' })),
  sezione: Type.Optional(Type.String({ pattern: '^[A-Za-z]$' })),
  bbox: Type.Optional(Type.Array(Type.Number(), { minItems: 4, maxItems: 4, description: '[west, south, east, north] EPSG:4326' })),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  language: Type.Optional(Type.Union([Type.Literal('it'), Type.Literal('en')])),
}, { additionalProperties: false });

export type ResolvedInput =
  | { mode: 'parcel'; istat: string; comune: string; province: string; belfiore: string; municipalityBbox: Bbox;
      foglio: string; particella: string; sezione?: string; title: string; language: 'it' | 'en' }
  | { mode: 'bbox'; bbox: Bbox; title: string; language: 'it' | 'en' };

let belfiore: Record<string, string> | undefined;
function belfioreCodes(): Record<string, string> {
  belfiore ??= (JSON.parse(readFileSync(new URL('../../../../../assets/discovery/istat-belfiore-2026.json', import.meta.url), 'utf8')) as { codes: Record<string, string> }).codes;
  return belfiore;
}

const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** Parcel (comune + foglio + particella) or bounding box, always inside the pack's region. */
export function resolveScreeningInput(raw: unknown, pack: ScreeningPack, index: PlaceIndex = administrativeIndex(),
  codes: Record<string, string> = belfioreCodes()): ResolvedInput {
  const input = raw as { comune?: string; foglio?: string; particella?: string; sezione?: string; bbox?: number[]; title?: string; language?: 'it' | 'en' };
  const language = input.language ?? 'it';
  const regional = index.places.filter((place) => place.regionCode === pack.region.regionCode);
  if (input.comune || input.foglio || input.particella) {
    if (!input.comune || !input.foglio || !input.particella) throw badRequest('A parcel needs comune, foglio and particella', 'agent_input_invalid');
    if (input.bbox) throw badRequest('Give either a parcel or a bbox, not both', 'agent_input_invalid');
    const wanted = input.comune.trim();
    const matches = /^\d{6}$/u.test(wanted) ? regional.filter((place) => place.code === wanted)
      : regional.filter((place) => [place.name, ...place.aliases].some((name) => normalize(name) === normalize(wanted)));
    if (matches.length !== 1) {
      throw badRequest(matches.length ? `"${wanted}" matches several municipalities: use the ISTAT code` : `"${wanted}" is not a municipality of ${pack.region.name}`,
        'agent_input_out_of_region');
    }
    const place = matches[0]!;
    const code = codes[place.code];
    if (!code) throw badRequest(`No cadastral code for ${place.name}`, 'agent_input_invalid');
    return { mode: 'parcel', istat: place.code, comune: place.name, province: place.province, belfiore: code, municipalityBbox: place.bbox,
      foglio: input.foglio.toUpperCase(), particella: input.particella.toUpperCase(), ...(input.sezione ? { sezione: input.sezione.toUpperCase() } : {}),
      title: input.title?.trim() || `${place.name}, foglio ${input.foglio}, particella ${input.particella}`, language };
  }
  const bbox = asBbox(input.bbox);
  if (!bbox) throw badRequest('Give a parcel (comune, foglio, particella) or a bbox [west, south, east, north]', 'agent_input_invalid');
  const rounded = bbox.map(round6) as Bbox;
  const { areaKm2 } = measureBbox(rounded);
  if (areaKm2 > pack.limits.maxAreaKm2) throw badRequest(`The area is ${areaKm2} km²; the limit is ${pack.limits.maxAreaKm2} km²`, 'agent_input_too_large');
  const [cx, cy] = [(rounded[0] + rounded[2]) / 2, (rounded[1] + rounded[3]) / 2];
  if (!regional.some(({ bbox: [w, s, e, n] }) => cx >= w && cx <= e && cy >= s && cy <= n)) {
    throw badRequest(`The area is outside ${pack.region.name}`, 'agent_input_out_of_region');
  }
  return { mode: 'bbox', bbox: rounded, title: input.title?.trim() || 'Area', language };
}
