import { setTimeout as delay } from 'node:timers/promises';
import { badGateway, notFound } from '../../../core/errors.js';
import { publicMetadata } from '../../../core/public-http.js';
import { isCadastreRejection, parcelReference, parseCadastralGml, sheetReference, type CadastralFeature } from './ade-cadastre.gml.js';
import type { Bbox } from './wfs.connector.js';

export const ADE_WFS_URL = 'https://wfs.cartografia.agenziaentrate.gov.it/inspire/wfs/owfs01.php';
// Undocumented proxy limits seen in the 2026-10-13 spike: larger boxes silently return nothing.
const SHEET_TILE: [number, number] = [0.06, 0.09]; // [lat, lon] degrees
const PARCEL_TILE: [number, number] = [0.012, 0.017];
const ATTEMPTS = 3;

type FetchText = (url: string, signal: AbortSignal) => Promise<{ status: number; text: string }>;

export interface SheetIndexCache {
  get(belfiore: string): Promise<CadastralFeature[] | null>;
  put(belfiore: string, sheets: CadastralFeature[]): Promise<void>;
}

/** Tiles covering a box, nearest to its centre first (a foglio is usually found in a few calls). */
export function tiles([west, south, east, north]: Bbox, [latStep, lonStep]: [number, number]): Bbox[] {
  const result: Bbox[] = [];
  for (let lat = south; lat < north; lat += latStep) {
    for (let lon = west; lon < east; lon += lonStep) result.push([lon, lat, Math.min(lon + lonStep, east), Math.min(lat + latStep, north)]);
  }
  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  const distance = (tile: Bbox) => Math.hypot((tile[0] + tile[2]) / 2 - cx, (tile[1] + tile[3]) / 2 - cy);
  return result.sort((a, b) => distance(a) - distance(b));
}

/**
 * Parcel lookup on the Agenzia delle Entrate INSPIRE WFS (CC BY 4.0). The service accepts GET only,
 * answers in GML with lat/lon axes, ignores attribute filters and rejects ~10% of valid requests
 * with HTTP 200: so the client tiles by bbox, matches references locally, changes the URL on each
 * retry and keeps one request in flight. See docs/adr/2026-10-13-ade-cadastre-lookup.md.
 */
export function createAdeCadastreClient(deps: { fetchText?: FetchText; cache?: SheetIndexCache; endpoint?: string; retryDelayMs?: number } = {}) {
  const endpoint = deps.endpoint ?? ADE_WFS_URL;
  const fetchText: FetchText = deps.fetchText ?? ((url, signal) => publicMetadata(url, { signal, timeoutMs: 15_000 }));
  let queue: Promise<unknown> = Promise.resolve();
  let nonce = 0;

  function features(typeName: 'CP:CadastralZoning' | 'CP:CadastralParcel', [west, south, east, north]: Bbox, signal: AbortSignal) {
    const run = async () => {
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        signal.throwIfAborted();
        const url = new URL(endpoint);
        for (const [key, value] of Object.entries({ service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: typeName,
          srsName: 'urn:ogc:def:crs:EPSG::6706', bbox: `${south},${west},${north},${east},urn:ogc:def:crs:EPSG::6706`, count: '100' })) {
          url.searchParams.set(key, value);
        }
        url.searchParams.set('_', String((nonce += 1))); // a rejected URL stays rejected: always send a new one
        const response = await fetchText(url.href, signal);
        if (response.status === 200 && !isCadastreRejection(response.text)) return parseCadastralGml(response.text);
        if (attempt + 1 < ATTEMPTS) await delay(deps.retryDelayMs ?? 1000, undefined, { signal });
      }
      throw badGateway('The cadastre service rejected the request', 'cadastre_unavailable');
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  }

  async function findSheet(belfiore: string, municipalityBbox: Bbox, sheet: string, section: string | undefined, signal: AbortSignal) {
    const reference = sheetReference(belfiore, sheet, section);
    const cached = await deps.cache?.get(belfiore);
    const hit = cached?.find((item) => item.reference === reference);
    if (hit) return hit;
    const seen = new Map<string, CadastralFeature>(cached?.map((item) => [item.reference, item]) ?? []);
    for (const tile of tiles(municipalityBbox, SHEET_TILE)) {
      for (const item of await features('CP:CadastralZoning', tile, signal)) {
        if (item.administrativeUnit === belfiore.toUpperCase()) seen.set(item.reference, item);
      }
      if (seen.has(reference)) break;
    }
    await deps.cache?.put(belfiore, [...seen.values()]);
    const found = seen.get(reference);
    if (!found) throw notFound(`Foglio ${sheet} not found in the cadastre`, 'cadastre_sheet_not_found');
    return found;
  }

  return {
    findSheet,
    /** Resolves comune + foglio + particella to the parcel geometry within ~20 s, or fails explicitly. */
    async findParcel(input: { belfiore: string; municipalityBbox: Bbox; sheet: string; parcel: string; section?: string }, signal?: AbortSignal) {
      const deadline = AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]);
      const sheet = await findSheet(input.belfiore, input.municipalityBbox, input.sheet, input.section, deadline);
      const reference = parcelReference(sheet.reference, input.parcel);
      for (const tile of tiles(sheet.bbox, PARCEL_TILE)) {
        const match = (await features('CP:CadastralParcel', tile, deadline)).find((item) => item.reference === reference);
        if (match) return { parcel: match, sheet };
      }
      throw notFound(`Particella ${input.parcel} not found in foglio ${input.sheet}`, 'cadastre_parcel_not_found');
    },
  };
}

export type AdeCadastreClient = ReturnType<typeof createAdeCadastreClient>;
