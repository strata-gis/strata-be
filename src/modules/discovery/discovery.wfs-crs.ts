import { object } from '../datahub/connectors/catalog.types.js';
import { intersects, type Bbox } from '../datahub/spatial.js';

const WGS84_NAMES = new Set(['epsg:4326', 'urn:ogc:def:crs:epsg::4326', 'urn:ogc:def:crs:epsg:6.6:4326',
  'http://www.opengis.net/def/crs/epsg/0/4326', 'urn:ogc:def:crs:ogc:1.3:crs84', 'urn:ogc:def:crs:ogc::crs84',
  'urn:ogc:def:crs:crs::84', 'ogc:crs84', 'crs84', 'http://www.opengis.net/def/crs/ogc/1.3/crs84']);

export function validateWfsCrs(page: Record<string, unknown>) {
  if (!page.crs) return; // RFC 7946 GeoJSON positions are longitude, latitude.
  const crs = object(page.crs);
  const name = object(crs.properties).name;
  if (crs.type !== 'name' || typeof name !== 'string' || !WGS84_NAMES.has(name.toLowerCase())) throw new Error('WFS ignored requested CRS');
}
export function validateWfsGeometry(value: unknown, aoi: Bbox) {
  const extent: Bbox = [Infinity, Infinity, -Infinity, -Infinity];
  let count = 0;
  function coordinates(value: unknown, depth: number) {
    if (depth > 32 || !Array.isArray(value) || !value.length) throw new Error('Invalid WFS coordinates');
    if (typeof value[0] === 'number') {
      const [x, y] = value as number[];
      if (value.length < 2 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))
        || x! < -180 || x! > 180 || y! < -90 || y! > 90) throw new Error('WFS coordinates do not match longitude/latitude order');
      extent[0] = Math.min(extent[0], x!); extent[1] = Math.min(extent[1], y!);
      extent[2] = Math.max(extent[2], x!); extent[3] = Math.max(extent[3], y!); count++;
    } else for (const child of value) coordinates(child, depth + 1);
  }
  function geometry(value: unknown, depth: number) {
    const g = object(value);
    if (depth > 32) throw new Error('WFS geometry nesting limit');
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) for (const child of g.geometries) geometry(child, depth + 1);
    else if (['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(String(g.type))) coordinates(g.coordinates, 0);
    else throw new Error('Unsupported WFS geometry');
  }
  geometry(value, 0);
  if (!count || !intersects(extent, aoi)) throw new Error('WFS geometry is outside the requested AOI; axis order or filter mismatch');
}
