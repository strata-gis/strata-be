import { badGateway } from '../../../core/errors.js';
import { publicMetadata, type PublicRequestOptions } from '../../../core/public-http.js';
import type { GeoJsonFeatureCollection } from './wfs.connector.js';

/** Query area in the layer's input SRID: a rectangle, or the exact polygon (e.g. a cadastral parcel). */
export type ArcgisGeometry =
  | { kind: 'envelope'; bbox: [number, number, number, number] }
  | { kind: 'polygon'; rings: number[][][] };

export interface ArcgisQuery {
  /** `…/MapServer/<layerId>` */
  layerUrl: string;
  geometry: ArcgisGeometry;
  srid: number;
  outFields: string[];
  where?: string;
  signal?: AbortSignal;
}

export interface ArcgisPresence {
  count: number;
  attributes: Array<Record<string, unknown>>;
  truncated: boolean;
}

type Request = (url: string, options: PublicRequestOptions) => Promise<{ status: number; text: string }>;

const PAGE = 1000;
const MAX_PAGES = 10;

function geometryParams(geometry: ArcgisGeometry): Record<string, string> {
  if (geometry.kind === 'envelope') {
    return { geometry: geometry.bbox.join(','), geometryType: 'esriGeometryEnvelope' };
  }
  return { geometry: JSON.stringify({ rings: geometry.rings }), geometryType: 'esriGeometryPolygon' };
}

/**
 * ArcGIS Server MapServer/FeatureServer `query` client (most Regione Lombardia layers). Uses the
 * public HTTP layer: SSRF checks, at most two requests per host, retries on 429/5xx and timeouts.
 * Spatial filtering is exact (esriSpatialRelIntersects) in the requested SRID.
 */
export function createArcgisRestClient(deps: { request?: Request; timeoutMs?: number } = {}) {
  const request = deps.request ?? publicMetadata;

  async function query(input: ArcgisQuery, extra: Record<string, string>): Promise<Record<string, unknown>> {
    const body = new URLSearchParams({
      f: 'json', where: input.where ?? '1=1', inSR: String(input.srid), spatialRel: 'esriSpatialRelIntersects',
      // '*' when no field is needed: id field names differ between layers (OBJECTID, FID…).
      outFields: input.outFields.length ? input.outFields.join(',') : '*', ...geometryParams(input.geometry), ...extra,
    });
    const response = await request(`${input.layerUrl.replace(/\/+$/u, '')}/query`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(), timeoutMs: deps.timeoutMs ?? 15_000, signal: input.signal,
    });
    if (response.status !== 200) throw badGateway(`ArcGIS REST returned HTTP ${response.status}`, 'arcgis_query_failed');
    let data: Record<string, unknown>;
    try { data = JSON.parse(response.text) as Record<string, unknown>; } catch { throw badGateway('ArcGIS REST returned a non-JSON response', 'arcgis_invalid_response'); }
    const error = data.error as { code?: number; message?: string } | undefined;
    if (error) throw badGateway(`ArcGIS REST error ${error.code ?? ''}: ${error.message ?? 'unknown'}`.trim(), 'arcgis_query_failed');
    return data;
  }

  const exceeded = (data: Record<string, unknown>) => data.exceededTransferLimit === true
    || (data.properties as { exceededTransferLimit?: boolean } | undefined)?.exceededTransferLimit === true;

  return {
    /** Attributes only: decides presence and classes without downloading any geometry. */
    async presence(input: ArcgisQuery, maxRecords = 2 * PAGE): Promise<ArcgisPresence> {
      const attributes: Array<Record<string, unknown>> = [];
      let truncated = false;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await query(input, { returnGeometry: 'false', resultOffset: String(attributes.length), resultRecordCount: String(PAGE) });
        const features = Array.isArray(data.features) ? data.features as Array<{ attributes?: Record<string, unknown> }> : [];
        attributes.push(...features.map((feature) => feature.attributes ?? {}));
        if (!exceeded(data) || features.length === 0) break;
        if (attributes.length >= maxRecords) { truncated = true; break; }
      }
      return { count: attributes.length, attributes, truncated };
    },

    /** Simplified geometries (GeoJSON in the query SRID) of the features that intersect the area. */
    async features(input: ArcgisQuery, options: { maxAllowableOffset?: number; maxFeatures?: number } = {}) {
      const maxFeatures = options.maxFeatures ?? 2 * PAGE;
      const features: Array<Record<string, unknown>> = [];
      let truncated = false;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await query(input, { f: 'geojson', returnGeometry: 'true', outSR: String(input.srid),
          resultOffset: String(features.length), resultRecordCount: String(PAGE),
          ...(options.maxAllowableOffset ? { maxAllowableOffset: String(options.maxAllowableOffset) } : {}) });
        const items = Array.isArray(data.features) ? data.features as Array<Record<string, unknown>> : [];
        features.push(...items);
        if (!exceeded(data) || items.length === 0) break;
        if (features.length >= maxFeatures) { truncated = true; break; }
      }
      const collection: GeoJsonFeatureCollection = { type: 'FeatureCollection', features: features.slice(0, maxFeatures) };
      return { collection, truncated, srid: input.srid };
    },
  };
}

export type ArcgisRestClient = ReturnType<typeof createArcgisRestClient>;
