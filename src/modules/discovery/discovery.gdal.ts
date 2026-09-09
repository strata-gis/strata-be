import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { object, array, string } from '../datahub/connectors/catalog.types.js';
import type { ExpandedFile } from './discovery.zip.js';
const exec = promisify(execFile);
export interface GisInspection {
  path: string; kind: 'vector' | 'raster'; nativeCrs: string; extent: number[];
  featureCount?: number; readable: boolean; layers?: string[]; checks: string[];
  observedGeographicExtent?: number[];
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
async function inspect(file: ExpandedFile): Promise<GisInspection[]> {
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
    if (lower.length !== 2 || upper.length !== 2 || !nativeCrs || array(result.size).length !== 2 || !array(result.bands).length || [...lower, ...upper].some((n) => !Number.isFinite(n))) throw new Error('Raster CRS or dimensions missing');
    return [{ path: file.name, kind: 'raster', nativeCrs, extent: [...lower, ...upper], readable: true, checks: ['gdal_open', 'native_crs', 'raster_dimensions'] }];
  }
  const layers = array(result.layers).map(object);
  if (!layers.length) throw new Error('Vector dataset has no layers');
  return layers.map((layer): GisInspection => {
    const geometry = array(layer.geometryFields).map(object);
    if (geometry.length !== 1) throw new Error('Each vector sublayer must have one unambiguous geometry field');
    const nativeCrs = crs(geometry[0]!.coordinateSystem);
    const extent = array(geometry[0]!.extent).map(Number);
    const featureCount = Number(layer.featureCount);
    if (!nativeCrs || extent.length !== 4 || extent.some((n) => !Number.isFinite(n)) || !Number.isSafeInteger(featureCount) || featureCount < 0) throw new Error('Vector CRS, extent or count missing');
    return { path: file.name, kind: 'vector', nativeCrs, extent, featureCount, readable: true,
      layers: [string(layer.name) ?? ''], checks: ['gdal_open', 'native_crs', 'extent', 'feature_count'] };
  });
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
    inspections.push(...await inspect(file));
  }
  return inspections;
}
