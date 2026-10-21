import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const GDAL_TIMEOUT_MS = 120_000;
const UTM32 = 'EPSG:32632';

export interface ClassifiedFeature {
  type: 'Feature';
  geometry: unknown;
  properties: { theme: string; class_key: string; redistribute: boolean };
}

export interface ClassOverlay {
  theme: string;
  classKey: string;
  /** Features of this class intersecting the area. */
  intersecting: number;
  areaM2: number;
  pctOfArea: number;
  /** Minimum distance from the area (0 when intersecting). */
  minDistanceM: number;
  /** Highest geometry dimension of the class: 0 points, 1 lines, 2 polygons. */
  dimension: number;
}

function collection(features: unknown[]) {
  return JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::32632' } }, features });
}

async function gdal(command: 'ogr2ogr', args: string[], cwd: string, signal?: AbortSignal) {
  return run(command, args, { cwd, timeout: GDAL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, signal });
}

/** Parses the CSV written by ogr2ogr for numeric aggregates (no quoting needed: identifiers come from the pack). */
function parseCsv(text: string): Array<Record<string, string>> {
  const [header, ...rows] = text.trim().split(/\r?\n/u);
  const keys = (header ?? '').split(',');
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i]!, value.replace(/^"|"$/gu, '')])));
}

/**
 * Deterministic overlay with GDAL + SpatiaLite (docs/adr/2026-10-13-gis-overlay-engine.md): the area
 * and the classified features (EPSG:32632) go into one GeoPackage, repaired with -makevalid; one SQL
 * query aggregates intersection area, share and minimum distance per theme and class. Identifiers in
 * SQL are fixed; theme and class values travel as data, never as SQL.
 */
export async function runOverlay(input: {
  workDir: string;
  area: { type: 'Feature'; geometry: unknown };
  features: ClassifiedFeature[];
  signal?: AbortSignal;
}): Promise<{ areaM2: number; classes: ClassOverlay[]; layersGpkg: Buffer }> {
  const dir = input.workDir;
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(join(dir, 'area.geojson'), collection([{ ...input.area, properties: { kind: 'area' } }]));
    await writeFile(join(dir, 'features.geojson'), collection(input.features));
    const common = ['-t_srs', UTM32, '-makevalid', '-nlt', 'PROMOTE_TO_MULTI'];
    await gdal('ogr2ogr', ['-f', 'GPKG', 'work.gpkg', 'area.geojson', '-nln', 'area', ...common], dir, input.signal);
    let classes: ClassOverlay[] = [];
    let areaM2 = 0;
    const areaCsv = await gdal('ogr2ogr', ['-f', 'CSV', '/vsistdout/', 'work.gpkg', '-dialect', 'SQLite', '-sql', 'SELECT ST_Area(geom) AS m2 FROM area'], dir, input.signal);
    areaM2 = Number(parseCsv(areaCsv.stdout)[0]?.m2 ?? 0);
    if (input.features.length) {
      await gdal('ogr2ogr', ['-f', 'GPKG', '-update', 'work.gpkg', 'features.geojson', '-nln', 'features', ...common], dir, input.signal);
      // Area of the union of the clipped features: overlapping features of one class count once.
      const sql = 'SELECT f.theme AS theme, f.class_key AS class_key, '
        + 'SUM(CASE WHEN ST_Intersects(a.geom, f.geom) THEN 1 ELSE 0 END) AS intersecting, '
        + 'COALESCE(ST_Area(ST_Union(CASE WHEN ST_Intersects(a.geom, f.geom) THEN ST_Intersection(a.geom, f.geom) END)), 0) AS area_m2, '
        + 'MIN(ST_Distance(a.geom, f.geom)) AS min_distance_m, MAX(ST_Dimension(f.geom)) AS dimension '
        + 'FROM area a, features f GROUP BY f.theme, f.class_key ORDER BY f.theme, f.class_key';
      const result = await gdal('ogr2ogr', ['-f', 'CSV', '/vsistdout/', 'work.gpkg', '-dialect', 'SQLite', '-sql', sql], dir, input.signal);
      classes = parseCsv(result.stdout).map((row) => {
        const area = Number(row.area_m2) || 0;
        return { theme: row.theme!, classKey: row.class_key!, intersecting: Number(row.intersecting) || 0, areaM2: Math.round(area * 10) / 10,
          pctOfArea: areaM2 > 0 ? Math.min(100, Math.round((area / areaM2) * 1000) / 10) : 0, minDistanceM: Math.round((Number(row.min_distance_m) || 0) * 10) / 10,
          dimension: Number(row.dimension) || 0 };
      });
    }
    // Downloadable layers: the area plus clipped features whose licence allows redistribution.
    await gdal('ogr2ogr', ['-f', 'GPKG', 'layers.gpkg', 'work.gpkg', 'area', '-nln', 'area'], dir, input.signal);
    if (input.features.length) {
      await gdal('ogr2ogr', ['-f', 'GPKG', '-update', 'layers.gpkg', 'work.gpkg', '-dialect', 'SQLite', '-nln', 'constraints', '-nlt', 'MULTIPOLYGON', '-sql',
        'SELECT f.theme AS theme, f.class_key AS class_key, CastToMultiPolygon(ST_Intersection(a.geom, f.geom)) AS geom FROM area a, features f '
        + 'WHERE f.redistribute = 1 AND ST_Intersects(a.geom, f.geom) AND GeometryType(ST_Intersection(a.geom, f.geom)) LIKE \'%POLYGON%\''], dir, input.signal);
    }
    return { areaM2: Math.round(areaM2 * 10) / 10, classes, layersGpkg: await readFile(join(dir, 'layers.gpkg')) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
