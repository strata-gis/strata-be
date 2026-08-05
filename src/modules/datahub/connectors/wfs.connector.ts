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

export function createWfsConnector(endpointUrl: string, fetcher: typeof fetch = fetch): WfsConnector {
  return {
    async extract(input) {
      validateBbox(input.bbox);
      if (endpointUrl.startsWith('local-test://')) return fakeFeatureCollection(endpointUrl, input);

      const pageSize = Math.min(Math.max(input.pageSize ?? 1_000, 1), 10_000);
      const maxFeatures = Math.min(Math.max(input.maxFeatures ?? 50_000, 1), 100_000);
      const features: Array<Record<string, unknown>> = [];
      let startIndex = 0;
      while (features.length < maxFeatures) {
        const url = new URL(endpointUrl);
        url.searchParams.set('service', 'WFS');
        url.searchParams.set('request', 'GetFeature');
        url.searchParams.set('version', '2.0.0');
        url.searchParams.set('typeNames', input.typeName);
        url.searchParams.set('outputFormat', 'application/json');
        url.searchParams.set('srsName', 'EPSG:4326');
        url.searchParams.set('bbox', `${input.bbox.join(',')},EPSG:4326`);
        url.searchParams.set('count', String(Math.min(pageSize, maxFeatures - features.length)));
        url.searchParams.set('startIndex', String(startIndex));
        const response = await fetcher(url, {
          headers: { accept: 'application/geo+json,application/json', 'user-agent': 'Strata-DataHub/1.0' },
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) throw badGateway(`WFS returned HTTP ${response.status}`, 'wfs_extract_failed');
        const page = (await response.json()) as Partial<GeoJsonFeatureCollection>;
        if (page.type !== 'FeatureCollection' || !Array.isArray(page.features)) {
          throw badGateway('WFS response is not a GeoJSON FeatureCollection', 'invalid_wfs_response');
        }
        features.push(...page.features.slice(0, maxFeatures - features.length));
        if (page.features.length < pageSize) break;
        startIndex += page.features.length;
      }
      return { type: 'FeatureCollection', features };
    },
  };
}
