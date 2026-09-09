import type { GisInspection } from './discovery.gdal.js';
import { intersects, type Bbox } from '../datahub/spatial.js';
import { transformEnvelope } from './discovery.crs-envelope.js';

async function geographicEnvelope(layer: GisInspection, signal?: AbortSignal): Promise<Bbox> {
  const bbox = await transformEnvelope(layer.extent as Bbox, layer.nativeCrs, 'EPSG:4326', signal);
  // Point and line datasets can have a zero-area envelope; preserve it.
  if (bbox.some((v) => !Number.isFinite(v)) || bbox[0] < -180 || bbox[2] > 180 || bbox[1] < -90 || bbox[3] > 90) throw new Error('Observed extent is invalid in EPSG:4326');
  return bbox;
}
export async function verifyObservedExtents(layers: GisInspection[], aoi: Bbox, signal?: AbortSignal) {
  for (const layer of layers) {
    layer.observedGeographicExtent = await geographicEnvelope(layer, signal);
    if (!intersects(layer.observedGeographicExtent as Bbox, aoi)) throw new Error(`Acquired layer is geographically incompatible with the AOI: ${layer.path}`);
    layer.checks.push('observed_extent_intersects_aoi');
  }
}
