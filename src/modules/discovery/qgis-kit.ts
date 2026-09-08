import { readZipEntries } from '../../core/zip.js';
import { isZipBuffer } from '../datahub/connectors/http-zip.connector.js';

const GEOJSON_GEOMETRY = new Set([
  'Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection',
]);

export type QgisLayerKind = 'geojson' | 'shapefile_zip' | 'geopackage' | 'empty_zip' | 'unreadable';

export interface QgisLayerReport {
  name: string;
  kind: QgisLayerKind;
  featureCount?: number;
  geometryType?: string;
  crs?: string;
  qgisOpenable: boolean;
  issues: string[];
}

export interface QgisKitReport {
  entries: string[];
  layers: QgisLayerReport[];
  manifest?: { workflow?: string; targetCrs?: string; bbox?: unknown; layerCount?: number };
  qgisOpenable: boolean;
  reprojectionRequired: boolean;
  issues: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function inspectGeoJson(name: string, data: Buffer): QgisLayerReport {
  const issues: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch {
    return { name, kind: 'unreadable', qgisOpenable: false, issues: ['invalid_json'] };
  }
  const collection = asRecord(parsed);
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    return { name, kind: 'unreadable', qgisOpenable: false, issues: ['not_feature_collection'] };
  }
  const geometries = collection.features.flatMap((feature) => {
    const record = asRecord(feature);
    if (record?.type !== 'Feature') {
      issues.push('feature_missing_type');
      return [];
    }
    const geometry = asRecord(record.geometry);
    if (!geometry || typeof geometry.type !== 'string' || !GEOJSON_GEOMETRY.has(geometry.type)) {
      issues.push('feature_missing_geometry');
      return [];
    }
    if (!Array.isArray(geometry.coordinates) && geometry.type !== 'GeometryCollection') {
      issues.push('feature_missing_coordinates');
      return [];
    }
    return [geometry.type];
  });
  if (collection.features.length === 0) issues.push('empty_layer');
  return {
    name,
    kind: 'geojson',
    featureCount: collection.features.length,
    geometryType: geometries[0],
    crs: 'EPSG:4326',
    qgisOpenable: issues.every((issue) => issue === 'empty_layer'),
    issues,
  };
}

export function inspectLayerZip(name: string, data: Buffer): QgisLayerReport {
  if (!isZipBuffer(data)) {
    return { name, kind: 'unreadable', qgisOpenable: false, issues: ['not_zip'] };
  }
  let entries;
  try {
    entries = readZipEntries(data);
  } catch {
    return { name, kind: 'unreadable', qgisOpenable: false, issues: ['zip_unreadable'] };
  }
  if (entries.length === 0) {
    return { name, kind: 'empty_zip', qgisOpenable: false, issues: ['empty_archive'] };
  }
  if (entries.some((entry) => entry.name.toLowerCase().endsWith('.gpkg') && entry.data.subarray(0, 16).toString().startsWith('SQLite format 3'))) {
    return { name, kind: 'geopackage', crs: 'from_gpkg', qgisOpenable: true, issues: [] };
  }
  const bases = new Map<string, Set<string>>();
  for (const entry of entries) {
    const file = entry.name.split('/').pop() ?? entry.name;
    const dot = file.lastIndexOf('.');
    if (dot < 1) continue;
    const base = file.slice(0, dot).toLowerCase();
    const ext = file.slice(dot + 1).toLowerCase();
    const bucket = bases.get(base) ?? new Set<string>();
    bucket.add(ext);
    bases.set(base, bucket);
  }
  const shapefile = [...bases.values()].find((exts) => exts.has('shp') && exts.has('shx') && exts.has('dbf'));
  if (!shapefile) {
    return { name, kind: 'unreadable', qgisOpenable: false, issues: ['missing_shapefile_sidecars'] };
  }
  const issues = shapefile.has('prj') ? [] : ['missing_prj'];
  return { name, kind: 'shapefile_zip', crs: shapefile.has('prj') ? 'from_prj' : undefined, qgisOpenable: true, issues };
}

export function inspectDiscoveryKit(buffer: Buffer): QgisKitReport {
  const issues: string[] = [];
  const entries = readZipEntries(buffer);
  const names = entries.map((entry) => entry.name);
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
  for (const required of ['manifest.json', 'provenance.json', 'README.md']) {
    if (!byName.has(required)) issues.push(`missing_${required}`);
  }
  let manifest: QgisKitReport['manifest'];
  const manifestRaw = byName.get('manifest.json');
  if (manifestRaw) {
    try {
      manifest = JSON.parse(manifestRaw.toString('utf8')) as QgisKitReport['manifest'];
    } catch {
      issues.push('invalid_manifest');
    }
  }
  const layers = entries
    .filter((entry) => entry.name.startsWith('layers/') && !entry.name.endsWith('/'))
    .map((entry) => {
      if (entry.name.endsWith('.geojson')) return inspectGeoJson(entry.name, entry.data);
      if (entry.name.endsWith('.zip')) return inspectLayerZip(entry.name, entry.data);
      if (entry.name.endsWith('.gpkg')) {
        const openable = entry.data.subarray(0, 16).toString().startsWith('SQLite format 3');
        const report: QgisLayerReport = {
          name: entry.name,
          kind: openable ? 'geopackage' : 'unreadable',
          qgisOpenable: openable,
          issues: openable ? [] : ['invalid_gpkg'],
        };
        return report;
      }
      return { name: entry.name, kind: 'unreadable' as const, qgisOpenable: false, issues: ['unsupported_layer_format'] };
    });
  if (layers.length === 0) issues.push('no_layers');
  const reprojectionRequired = Boolean(manifest?.targetCrs && manifest.targetCrs !== 'EPSG:4326');
  return {
    entries: names,
    layers,
    manifest,
    qgisOpenable: issues.length === 0 && layers.some((layer) => layer.qgisOpenable),
    reprojectionRequired,
    issues,
  };
}
