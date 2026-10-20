import { XMLParser } from 'fast-xml-parser';
import type { Bbox } from './wfs.connector.js';

/** One CadastralParcel or CadastralZoning (foglio) from the AdE INSPIRE WFS, in lon/lat. */
export interface CadastralFeature {
  reference: string;
  label: string;
  administrativeUnit: string;
  validFrom?: string;
  /** Polygons as rings of [lon, lat] (EPSG:6706 ≈ ETRS89, lon/lat order). */
  polygons: number[][][][];
  bbox: Bbox;
}

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, isArray: (name) =>
  ['member', 'surfaceMember', 'interior', 'polygonMember'].includes(name) });

const list = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** GML 3.2 posList in EPSG:6706 is latitude first: swap to [lon, lat]. */
function ring(node: unknown): number[][] {
  const linear = (node as { LinearRing?: { posList?: string } } | undefined)?.LinearRing;
  const values = String(linear?.posList ?? '').trim().split(/\s+/u).map(Number);
  const points: number[][] = [];
  for (let i = 0; i + 1 < values.length; i += 2) points.push([values[i + 1]!, values[i]!]);
  return points;
}

function polygon(node: Record<string, unknown>): number[][][] {
  return [ring(node.exterior), ...list(node.interior as unknown[]).map(ring)].filter((points) => points.length >= 4);
}

function polygons(geometry: Record<string, unknown> | undefined): number[][][][] {
  if (!geometry) return [];
  if (geometry.Polygon) return [polygon(geometry.Polygon as Record<string, unknown>)];
  const surface = (geometry.MultiSurface ?? geometry.MultiPolygon) as Record<string, unknown> | undefined;
  if (!surface) return [];
  return [...list(surface.surfaceMember as unknown[]), ...list(surface.polygonMember as unknown[])]
    .map((member) => polygon((member as { Polygon: Record<string, unknown> }).Polygon));
}

function bboxOf(shapes: number[][][][]): Bbox {
  const points = shapes.flat(2);
  const lons = points.map((point) => point[0]!);
  const lats = points.map((point) => point[1]!);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** True when the proxy answered with an exception (it does so with HTTP 200 and "Richiesta non valida"). */
export function isCadastreRejection(xml: string): boolean {
  return /Richiesta non valida|ExceptionReport|ServiceException/iu.test(xml.slice(0, 4000));
}

export function parseCadastralGml(xml: string): CadastralFeature[] {
  const root = parser.parse(xml) as { FeatureCollection?: { member?: unknown[] } };
  return list(root.FeatureCollection?.member).flatMap((member) => {
    const [feature] = Object.values(member as Record<string, Record<string, unknown>>);
    if (!feature) return [];
    const shapes = polygons(feature.msGeometry as Record<string, unknown> | undefined);
    const reference = String(feature.NATIONALCADASTRALREFERENCE ?? feature.NATIONALCADASTRALZONINGREFERENCE ?? '');
    if (!reference || shapes.length === 0) return [];
    return [{ reference, label: String(feature.LABEL ?? ''), administrativeUnit: String(feature.ADMINISTRATIVEUNIT ?? ''),
      validFrom: feature.BEGINLIFESPANVERSION ? String(feature.BEGINLIFESPANVERSION) : undefined, polygons: shapes, bbox: bboxOf(shapes) }];
  });
}

/**
 * National reference of a foglio: Belfiore + sezione ('_' if none) + foglio (4 digits) + allegato
 * + sviluppo ('0' if none). "65A" is foglio 65, allegato A → `F205_0065A0`.
 */
export function sheetReference(belfiore: string, sheet: string, section = '_'): string {
  const match = /^(\d{1,4})([A-Z])?$/u.exec(sheet.trim().toUpperCase());
  if (!match) throw new Error(`Invalid foglio ${sheet}`);
  return `${belfiore.toUpperCase()}${section.toUpperCase() || '_'}${match[1]!.padStart(4, '0')}${match[2] ?? '0'}0`;
}

export function parcelReference(sheetRef: string, parcel: string): string {
  return `${sheetRef}.${parcel.trim().toUpperCase()}`;
}
