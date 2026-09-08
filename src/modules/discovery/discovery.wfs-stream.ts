import { Readable } from 'node:stream';
import { publicMetadata } from '../../core/public-http.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { createWfsConnector, type Bbox } from '../datahub/connectors/wfs.connector.js';

export function wfsFeatureStream(url: string, typeName: string, bbox: Bbox, signal: AbortSignal, localTest = false) {
  const summary = { featureCount: 0, truncated: false, nativeCrs: 'EPSG:4326', pages: 0 };
  async function* chunks() {
    yield '{"type":"FeatureCollection","features":[';
    const seen = new Set<string>();
    for (let offset = 0; offset < 50_000; offset += 1000) {
      let page: Record<string, unknown>;
      if (localTest && url.startsWith('local-test://')) page = await createWfsConnector(url).extract({ typeName, bbox }) as unknown as Record<string, unknown>;
      else {
        const target = new URL(url);
        for (const [key, value] of Object.entries({ service: 'WFS', request: 'GetFeature', version: '2.0.0', typeNames: typeName,
          outputFormat: 'application/json', srsName: 'urn:ogc:def:crs:OGC:1.3:CRS84',
          bbox: `${bbox.join(',')},urn:ogc:def:crs:OGC:1.3:CRS84`, count: '1000', startIndex: String(offset) })) target.searchParams.set(key, value);
        const response = await publicMetadata(target.href, { signal });
        if (response.status !== 200) throw new Error(`WFS HTTP ${response.status}`);
        page = object(JSON.parse(response.text));
      }
      summary.pages++;
      if (page.type !== 'FeatureCollection' || !Array.isArray(page.features)) throw new Error('Invalid WFS FeatureCollection');
      const declaredCrs = JSON.stringify(page.crs ?? '');
      if (page.crs && !/4326|CRS84/u.test(declaredCrs)) throw new Error('WFS ignored requested CRS');
      let added = 0;
      for (const raw of page.features) {
        const feature = object(raw);
        if (feature.type !== 'Feature' || !feature.geometry) throw new Error('Invalid WFS feature');
        const id = feature.id === undefined ? undefined : String(feature.id);
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        if (summary.featureCount++) yield ',';
        yield JSON.stringify(feature);
        added++;
      }
      if (page.features.length < 1000 || Number(page.numberMatched) === summary.featureCount) break;
      if (!added) throw new Error('WFS pagination repeats the same page');
      if (offset === 49_000) summary.truncated = true;
    }
    yield ']}';
  }
  return { stream: Readable.from(chunks()), summary };
}
