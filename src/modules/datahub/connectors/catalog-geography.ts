import { asBbox, type Bbox } from '../spatial.js';
import { array, object, string } from './catalog.types.js';

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
export function metadataEnvelope(value: unknown): Bbox | undefined {
  const root = object(decoded(value));
  const declared = asBbox(root.bbox ?? value);
  if (declared) return declared;
  if (root.type === 'Feature') return metadataEnvelope(root.geometry);
  if (root.type === 'FeatureCollection') {
    const boxes = array(root.features).map(metadataEnvelope).filter((b): b is Bbox => Boolean(b));
    return boxes.length ? asBbox([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
      Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]) : undefined;
  }
  if (!['Polygon', 'MultiPolygon'].includes(String(root.type))) return;
  const points: number[][] = [];
  function visit(item: unknown, depth: number) {
    if (depth > 5 || !Array.isArray(item)) return;
    if (item.length >= 2 && typeof item[0] === 'number' && typeof item[1] === 'number') points.push(item);
    else item.forEach((child) => visit(child, depth + 1));
  }
  visit(root.coordinates, 0);
  if (!points.length || points.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return;
  const box = points.reduce((b, p) => [Math.min(b[0]!, p[0]!), Math.min(b[1]!, p[1]!), Math.max(b[2]!, p[0]!), Math.max(b[3]!, p[1]!)], [Infinity, Infinity, -Infinity, -Infinity]);
  return asBbox(box);
}
export function ckanGeography(record: Record<string, unknown>) {
  const extras = Object.fromEntries(array(record.extras).map(object).filter((e) => typeof e.key === 'string').map((e) => [String(e.key), e.value]));
  const fields = { ...extras, ...record };
  const spatial = decoded(fields.spatial);
  const refs = [fields.geographical_geonames_url, fields.geographical_name, fields.administrative_code,
    fields.istat_code, fields.codice_istat, fields.territory, typeof spatial === 'string' ? spatial : undefined,
    ...array(decoded(fields.spatial_coverage)).flatMap((v) => [object(v).uri, object(v).label])];
  return { bbox: metadataEnvelope(record.bbox) ?? metadataEnvelope(spatial),
    administrativeReferences: refs.map(string).filter((v): v is string => Boolean(v)),
    publisher: { name: string(fields.publisher_name) ?? string(object(fields.organization).title),
      identifier: string(fields.publisher_identifier) ?? string(fields.holder_identifier) } };
}
export function observationPeriod(value: unknown) {
  const periods = array(decoded(value)).map(object);
  const dates = periods.flatMap((p) => [p.temporal_start ?? p.start, p.temporal_end ?? p.end])
    .filter((v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/u.test(v) && Number.isFinite(Date.parse(v))).sort();
  return dates.length ? { start: dates[0], end: dates.at(-1) } : undefined;
}
