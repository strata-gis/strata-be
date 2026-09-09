import { Readable } from 'node:stream';
import { publicMetadata } from '../../core/public-http.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { createWfsConnector, type Bbox } from '../datahub/connectors/wfs.connector.js';
import { validateWfsCrs, validateWfsGeometry } from './discovery.wfs-crs.js';
import { createHash } from 'node:crypto';
import { normalizedEpsg, transformEnvelope } from './discovery.crs-envelope.js';
import { intersects } from '../datahub/spatial.js';

export function wfsFeatureStream(url: string, typeName: string, bbox: Bbox, signal: AbortSignal, options: { localTest?: boolean; nativeCrs?: string } = {}) {
  const summary = { featureCount: 0, truncated: false, nativeCrs: 'EPSG:4326', pages: 0, numberMatched: undefined as number | undefined,
    filterNativeCrs: undefined as string | undefined, filterEnvelope: [...bbox] as Bbox, envelopeOnlyFeatures: 0 };
  async function* chunks() {
    if (options.nativeCrs) {
      const native = normalizedEpsg(options.nativeCrs);
      if (!native) throw new Error('WFS native filter CRS is not recognized');
      // Reprojected rectangular BBOX filters can include features outside the original geographic rectangle.
      const filter = await transformEnvelope(bbox, 'EPSG:4326', native, signal);
      const geographic = await transformEnvelope(filter, native, 'EPSG:4326', signal);
      if (geographic[0] < -180 || geographic[2] > 180 || geographic[1] < -90 || geographic[3] > 90) throw new Error('WFS filter envelope cannot be verified');
      summary.filterNativeCrs = native;
      summary.filterEnvelope = [Math.min(bbox[0], geographic[0]), Math.min(bbox[1], geographic[1]),
        Math.max(bbox[2], geographic[2]), Math.max(bbox[3], geographic[3])];
    }
    yield '{"type":"FeatureCollection","features":[';
    const seen = new Set<string>();
    let offset = 0;
    for (let index = 0; index < 100; index++) {
      let page: Record<string, unknown>;
      if (options.localTest && url.startsWith('local-test://')) {
        page = await createWfsConnector(url).extract({ typeName, bbox }) as unknown as Record<string, unknown>;
        page.numberMatched = Array.isArray(page.features) ? page.features.length : 0;
      }
      else {
        const target = new URL(url);
        for (const [key, value] of Object.entries({ service: 'WFS', request: 'GetFeature', version: '2.0.0', typeNames: typeName,
          outputFormat: 'application/json', srsName: 'urn:ogc:def:crs:OGC:1.3:CRS84',
          bbox: `${bbox.join(',')},urn:ogc:def:crs:OGC:1.3:CRS84`, count: String(Math.min(1000, 50_000 - offset)), startIndex: String(offset) })) target.searchParams.set(key, value);
        const response = await publicMetadata(target.href, { signal });
        if (response.status !== 200) throw new Error(`WFS HTTP ${response.status}`);
        page = object(JSON.parse(response.text));
      }
      summary.pages++;
      if (page.type !== 'FeatureCollection' || !Array.isArray(page.features)) throw new Error('Invalid WFS FeatureCollection');
      validateWfsCrs(page);
      const matched = page.numberMatched == null || page.numberMatched === 'unknown' ? undefined : Number(page.numberMatched);
      if (matched !== undefined && (!Number.isSafeInteger(matched) || matched < 0)) throw new Error('Invalid WFS numberMatched');
      if (summary.numberMatched !== undefined && matched !== undefined && summary.numberMatched !== matched) throw new Error('WFS count changed during pagination');
      summary.numberMatched ??= matched;
      if (page.numberReturned !== undefined && Number(page.numberReturned) !== page.features.length) throw new Error('WFS numberReturned mismatch');
      let added = 0;
      for (const raw of page.features) {
        const feature = object(raw);
        if (feature.type !== 'Feature' || !feature.geometry) throw new Error('Invalid WFS feature');
        const extent = validateWfsGeometry(feature.geometry, summary.filterEnvelope);
        if (!intersects(extent, bbox)) summary.envelopeOnlyFeatures++;
        const id = feature.id === undefined ? `hash:${createHash('sha256').update(JSON.stringify(feature)).digest('hex')}` : `id:${String(feature.id)}`;
        if (seen.has(id)) throw new Error('WFS pagination contains duplicate features');
        seen.add(id);
        if (summary.featureCount++) yield ',';
        yield JSON.stringify(feature);
        added++;
      }
      if (summary.numberMatched !== undefined && summary.featureCount > summary.numberMatched) throw new Error('WFS exceeded numberMatched');
      if (summary.numberMatched === summary.featureCount || (page.features.length === 0 && summary.numberMatched === undefined)) break;
      if (!added) throw new Error('WFS pagination repeats the same page');
      offset += page.features.length;
      if (offset >= 50_000 || index === 99) { summary.truncated = true; break; }
    }
    yield ']}';
  }
  return { stream: Readable.from(chunks()), summary };
}
