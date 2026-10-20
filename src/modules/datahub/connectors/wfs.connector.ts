import { createHash } from 'node:crypto';
import { badGateway, badRequest } from '../../../core/errors.js';

export type Bbox = [number, number, number, number];

export interface WfsExtractInput {
  typeName: string;
  bbox: Bbox;
  pageSize?: number;
  maxFeatures?: number;
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: Array<Record<string, unknown>>;
}

export interface WfsConnector {
  extract(input: WfsExtractInput): Promise<GeoJsonFeatureCollection>;
}

export function validateBbox(value: readonly number[]): Bbox {
  if (
    value.length !== 4 ||
    value.some((coordinate) => !Number.isFinite(coordinate)) ||
    value[0]! >= value[2]! ||
    value[1]! >= value[3]! ||
    value[0]! < -180 ||
    value[2]! > 180 ||
    value[1]! < -90 ||
    value[3]! > 90
  ) {
    throw badRequest('bbox must be [minX,minY,maxX,maxY] in EPSG:4326', 'invalid_bbox');
  }
  return [value[0]!, value[1]!, value[2]!, value[3]!];
}

function fakeFeatureCollection(endpointUrl: string, input: WfsExtractInput): GeoJsonFeatureCollection {
  const seed = createHash('sha256')
    .update(`${endpointUrl}|${input.typeName}|${input.bbox.join(',')}`)
    .digest('hex')
    .slice(0, 16);
  const [minX, minY, maxX, maxY] = input.bbox;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: `fake-${seed}`,
        properties: { source: 'deterministic-wfs-test', typeName: input.typeName, seed },
        geometry: {
          type: 'Point',
          coordinates: [(minX + maxX) / 2, (minY + maxY) / 2],
        },
      },
    ],
  };
}

/** How a WFS extract went: an empty result is never proof that nothing is there. */
export interface WfsExtractDiagnostics {
  outputFormat: string;
  pages: number;
  /** True when the server answered with zero features: callers must treat it as "unknown". */
  emptyResultUnverified: boolean;
}

// Servers disagree on the GeoJSON format name (GeoServer: application/json, ArcGIS: GEOJSON).
const OUTPUT_FORMATS = ['application/json', 'GEOJSON', 'json', 'application/geo+json'];
const SORT_KEYS = ['ogc_fid', 'fid', 'objectid', 'OBJECTID', 'gid', 'id'];
const LAT_LON_EPSG_4326 = 'urn:ogc:def:crs:EPSG::4326';

/**
 * WFS 2.0 BBOX in the URN form with authority axis order (latitude, longitude). The short
 * "EPSG:4326" with longitude first is ambiguous: ArcGIS reads it as lat/lon and silently returns
 * nothing, which a constraint screening would read as "no constraint".
 */
export function wfsBboxParam([minLon, minLat, maxLon, maxLat]: Bbox): string {
  return `${minLat},${minLon},${maxLat},${maxLon},${LAT_LON_EPSG_4326}`;
}

/** GeoServer refuses startIndex without sortBy; pick a stable attribute seen on the first page. */
function sortKeyFor(features: Array<Record<string, unknown>>): string | undefined {
  const properties = features[0]?.properties;
  const keys = properties && typeof properties === 'object' ? Object.keys(properties) : [];
  return SORT_KEYS.find((key) => keys.includes(key)) ?? keys[0];
}

async function readGeoJson(response: Response): Promise<Partial<GeoJsonFeatureCollection> | undefined> {
  if (!response.ok) return undefined;
  const text = await response.text();
  try {
    return JSON.parse(text) as Partial<GeoJsonFeatureCollection>;
  } catch {
    return undefined; // XML ExceptionReport: usually an unsupported outputFormat
  }
}

export function createWfsConnector(endpointUrl: string, fetcher: typeof fetch = fetch): WfsConnector & {
  extractWithDiagnostics(input: WfsExtractInput): Promise<GeoJsonFeatureCollection & { diagnostics: WfsExtractDiagnostics }>;
} {
  let workingFormat: string | undefined;

  async function getPage(input: WfsExtractInput, count: number, startIndex: number, sortBy: string | undefined) {
    const formats = workingFormat ? [workingFormat] : OUTPUT_FORMATS;
    let lastStatus = 0;
    for (const outputFormat of formats) {
      const url = new URL(endpointUrl);
      url.searchParams.set('service', 'WFS');
      url.searchParams.set('request', 'GetFeature');
      url.searchParams.set('version', '2.0.0');
      url.searchParams.set('typeNames', input.typeName);
      url.searchParams.set('outputFormat', outputFormat);
      url.searchParams.set('srsName', 'EPSG:4326');
      url.searchParams.set('bbox', wfsBboxParam(input.bbox));
      url.searchParams.set('count', String(count));
      if (startIndex > 0) {
        url.searchParams.set('startIndex', String(startIndex));
        if (sortBy) url.searchParams.set('sortBy', sortBy);
      }
      const response = await fetcher(url, {
        headers: { accept: 'application/geo+json,application/json', 'user-agent': 'Strata-DataHub/1.0' },
        signal: AbortSignal.timeout(30_000),
      });
      lastStatus = response.status;
      const page = await readGeoJson(response);
      if (page?.type === 'FeatureCollection' && Array.isArray(page.features)) {
        workingFormat = outputFormat;
        return { features: page.features, outputFormat };
      }
      if (response.status >= 500) break;
    }
    if (lastStatus && lastStatus !== 200) throw badGateway(`WFS returned HTTP ${lastStatus}`, 'wfs_extract_failed');
    throw badGateway('WFS response is not a GeoJSON FeatureCollection', 'invalid_wfs_response');
  }

  async function extractWithDiagnostics(input: WfsExtractInput) {
    validateBbox(input.bbox);
    if (endpointUrl.startsWith('local-test://')) {
      return { ...fakeFeatureCollection(endpointUrl, input), diagnostics: { outputFormat: 'local-test', pages: 1, emptyResultUnverified: false } };
    }
    const pageSize = Math.min(Math.max(input.pageSize ?? 1_000, 1), 10_000);
    const maxFeatures = Math.min(Math.max(input.maxFeatures ?? 50_000, 1), 100_000);
    const features: Array<Record<string, unknown>> = [];
    let pages = 0;
    let outputFormat = '';
    let sortBy: string | undefined;
    while (features.length < maxFeatures) {
      const page = await getPage(input, Math.min(pageSize, maxFeatures - features.length), features.length, sortBy);
      pages += 1;
      outputFormat = page.outputFormat;
      sortBy ??= sortKeyFor(page.features);
      features.push(...page.features.slice(0, maxFeatures - features.length));
      if (page.features.length < pageSize) break;
    }
    return { type: 'FeatureCollection' as const, features, diagnostics: { outputFormat, pages, emptyResultUnverified: features.length === 0 } };
  }

  return {
    extractWithDiagnostics,
    async extract(input) {
      const { type, features } = await extractWithDiagnostics(input);
      return { type, features };
    },
  };
}
