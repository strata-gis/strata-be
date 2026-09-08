import { asBbox, type Bbox } from '../spatial.js';
import { array, object, string, type HarvestedRecord } from './catalog.types.js';
import { descendants, parseCatalogXml, xmlText } from './catalog.xml.js';
export function parseWmsLayers(xml: string, url: string): HarvestedRecord[] {
  const root = parseCatalogXml(xml);
  const records: HarvestedRecord[] = [];
  function walk(value: unknown, inherited?: Bbox) {
    const node = object(value);
    const box = object(node.EX_GeographicBoundingBox);
    const legacy = object(node.LatLonBoundingBox);
    const bbox = asBbox(['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude'].map((k) => Number(xmlText(box[k]))))
      ?? asBbox(['@_minx', '@_miny', '@_maxx', '@_maxy'].map((k) => Number(legacy[k]))) ?? inherited;
    const name = xmlText(node.Name);
    if (name) records.push({ externalId: name, title: xmlText(node.Title) ?? name, description: xmlText(node.Abstract),
      keywords: descendants(node.KeywordList, 'Keyword').map(xmlText).filter((v): v is string => Boolean(v)),
      bbox, format: 'WMS', serviceUri: url, distributions: [{ id: name, url, protocol: 'WMS', typeName: name,
        nativeCrs: array(node.CRS ?? node.SRS).map(string).find(Boolean) }] });
    for (const child of array(node.Layer)) walk(child, bbox);
  }
  for (const layer of descendants(root, 'Layer')) walk(layer);
  return records;
}
