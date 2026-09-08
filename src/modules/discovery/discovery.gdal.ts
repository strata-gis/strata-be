import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { object, array, string } from '../datahub/connectors/catalog.types.js';
import type { ExpandedFile } from './discovery.zip.js';
const exec = promisify(execFile);
export interface GisInspection {
  path: string; kind: 'vector' | 'raster'; nativeCrs: string; extent: number[];
  featureCount?: number; readable: boolean; layers?: string[]; checks: string[];
}
function crs(system: unknown): string | undefined {
  const root = object(system);
  const id = object(object(root.projjson).id);
  if (id.authority === 'EPSG' && id.code) return `EPSG:${id.code}`;
  const wkt = string(root.wkt);
  if (!wkt) return;
  const matches = [...wkt.matchAll(/(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)/gu)];
  return matches.length ? `EPSG:${matches.at(-1)![1]}` : wkt;
}
async function inspect(file: ExpandedFile): Promise<GisInspection> {
  const raster = /\.tiff?$/iu.test(file.name);
  const driver = /\.shp$/iu.test(file.name) ? 'ESRI Shapefile' : /\.gpkg$/iu.test(file.name) ? 'GPKG' : 'GeoJSON';
  const args = raster ? ['-json', '-nomd', '-norat', '-noct', '-if', 'GTiff', file.path]
    : ['-json', '-so', '-al', '-if', driver, file.path];
  // Fixed programs, fixed drivers, local paths only. No user commands or /vsicurl resources.
  const { stdout } = await exec(raster ? 'gdalinfo' : 'ogrinfo', args, { timeout: 30_000, maxBuffer: 2_097_152,
    env: { ...process.env, GDAL_CACHEMAX: '32', GDAL_PAM_ENABLED: 'NO', CPL_VSIL_CURL_ALLOWED_EXTENSIONS: '' } });
  const result = object(JSON.parse(stdout));
  if (raster) {
    const nativeCrs = crs(result.coordinateSystem);
    const corners = object(result.cornerCoordinates);
    const lower = array(corners.lowerLeft).map(Number);
    const upper = array(corners.upperRight).map(Number);
    if (!nativeCrs || array(result.size).length !== 2 || !array(result.bands).length || [...lower, ...upper].some((n) => !Number.isFinite(n))) throw new Error('Raster CRS or dimensions missing');
    return { path: file.name, kind: 'raster', nativeCrs, extent: [...lower, ...upper], readable: true, checks: ['gdal_open', 'native_crs', 'raster_dimensions'] };
  }
  const layers = array(result.layers).map(object);
  const geometries = layers.flatMap((layer) => array(layer.geometryFields).map(object));
  const systems = geometries.map((g) => crs(g.coordinateSystem));
  const extents = geometries.map((g) => array(g.extent).map(Number));
  if (!layers.length || !systems.length || systems.some((s) => !s) || new Set(systems).size !== 1
    || extents.some((e) => e.length !== 4 || e.some((n) => !Number.isFinite(n)))) throw new Error('Vector geometry, CRS or extent missing or heterogeneous');
  const extent = [Math.min(...extents.map((e) => e[0]!)), Math.min(...extents.map((e) => e[1]!)),
    Math.max(...extents.map((e) => e[2]!)), Math.max(...extents.map((e) => e[3]!))];
  const featureCount = layers.reduce((sum, layer) => sum + Number(layer.featureCount ?? 0), 0);
  return { path: file.name, kind: 'vector', nativeCrs: systems[0]!, extent, featureCount, readable: true,
    layers: layers.map((l) => string(l.name) ?? ''), checks: ['gdal_open', 'native_crs', 'extent', 'feature_count'] };
}
export async function inspectGisFiles(files: ExpandedFile[]) {
  const spatial = files.filter((file) => /\.(shp|gpkg|geojson|tiff?)$/iu.test(file.name));
  if (!spatial.length || spatial.length > 64) throw new Error('No GIS files or too many layers');
  const inspections: GisInspection[] = [];
  for (const file of spatial) {
    if (/\.shp$/iu.test(file.name)) for (const extension of ['shx', 'dbf', 'prj']) {
      const sidecar = file.name.replace(/\.shp$/iu, `.${extension}`).toLowerCase();
      if (!files.some((item) => item.name.toLowerCase() === sidecar)) throw new Error(`Missing shapefile ${extension} sidecar`);
    }
    inspections.push(await inspect(file));
  }
  return inspections;
}
