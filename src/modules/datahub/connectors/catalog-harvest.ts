export { parseCswRecords, parseWfsTypeNames } from './catalog-harvest.xml.js';
export { parseCkanPackages, parseStacItems } from './catalog-harvest.json.js';
export type { HarvestedRecord, Distribution } from './catalog.types.js';
import type { HarvestedRecord } from './catalog.types.js';

export function fakeHarvestRecords(endpointUrl: string, protocol: string): HarvestedRecord[] {
  const slug = endpointUrl.replace(/^local-test:\/\//u, '');
  return [{
    externalId: `${slug}-layer-1`,
    title: `${slug} ${protocol === 'WFS' ? 'boundary ' : ''}harvested layer`,
    description: `Synthetic ${protocol} harvest for local tests.`,
    keywords: [slug.toLowerCase(), protocol.toLowerCase(), 'harvest'],
    format: protocol,
    serviceUri: endpointUrl,
    distributions: protocol === 'WFS' ? [{ id: `${slug}-layer-1`, url: endpointUrl, protocol: 'WFS',
      typeName: `${slug}-layer-1`, format: 'geojson', nativeCrs: 'EPSG:4326' }] : [],
    bbox: [0, 0, 10, 10], license: 'CC0-1.0',
  }];
}
