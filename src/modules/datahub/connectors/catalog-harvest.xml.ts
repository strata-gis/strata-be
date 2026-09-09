import { asBbox } from '../spatial.js';
import { array, distribution, object, string, type Distribution, type HarvestedRecord } from './catalog.types.js';
import { descendants, firstText, parseCatalogXml, xmlText } from './catalog.xml.js';
function wgsBbox(value: unknown) {
  const box = descendants(value, 'WGS84BoundingBox')[0];
  if (!box) return;
  const lower = firstText(box, 'LowerCorner')?.split(/\s+/u).map(Number);
  const upper = firstText(box, 'UpperCorner')?.split(/\s+/u).map(Number);
  return lower && upper ? asBbox([...lower, ...upper]) : undefined;
}
export function parseWfsTypeNames(xml: string, endpointUrl?: string): HarvestedRecord[] {
  const root = parseCatalogXml(xml);
  const operation = descendants(root, 'Operation').find((v) => object(v)['@_name'] === 'GetFeature');
  const getFeatureUrl = string(object(descendants(operation, 'Get')[0])['@_href']) ?? endpointUrl;
  const records = descendants(root, 'FeatureType').flatMap((node): HarvestedRecord[] => {
    const externalId = firstText(node, 'Name');
    if (!externalId) return [];
    const nativeCrs = firstText(node, 'DefaultCRS') ?? firstText(node, 'DefaultSRS') ?? firstText(node, 'SRS');
    return [{ externalId, title: firstText(node, 'Title') ?? externalId,
      description: firstText(node, 'Abstract'), keywords: descendants(node, 'Keyword').map(xmlText).filter((v): v is string => Boolean(v)),
      bbox: wgsBbox(node), format: 'WFS', serviceUri: getFeatureUrl,
      distributions: getFeatureUrl ? [{ id: externalId, url: getFeatureUrl, protocol: 'WFS',
        format: 'geojson', typeName: externalId, nativeCrs }] : [] }];
  });
  return [...new Map(records.map((r) => [r.externalId, r])).values()];
}
export function parseCswRecords(xml: string): HarvestedRecord[] {
  const root = parseCatalogXml(xml);
  const nodes = [...descendants(root, 'Record'), ...descendants(root, 'MD_Metadata')];
  return nodes.flatMap((node): HarvestedRecord[] => {
    const externalId = firstText(node, 'identifier') ?? firstText(node, 'fileIdentifier');
    const title = firstText(node, 'title');
    if (!externalId || !title) return [];
    const distributions: Distribution[] = [];
    for (const resource of descendants(node, 'CI_OnlineResource')) {
      const item = distribution(firstText(resource, 'URL'), firstText(resource, 'protocol'), `link-${distributions.length}`);
      if (item) distributions.push(item);
    }
    for (const reference of [...descendants(node, 'references'), ...descendants(node, 'URI')]) {
      const item = distribution(xmlText(reference), object(reference)['@_scheme'] ?? object(reference)['@_protocol'], `link-${distributions.length}`);
      if (item) distributions.push(item);
    }
    const geographic = descendants(node, 'EX_GeographicBoundingBox')[0];
    const bbox = wgsBbox(node) ?? (geographic ? asBbox(['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude']
      .map((key) => Number(firstText(geographic, key)))) : undefined);
    return [{ externalId, title, description: firstText(node, 'abstract'),
      keywords: [...descendants(node, 'subject'), ...descendants(node, 'keyword')].flatMap(array).map(xmlText).filter((v): v is string => Boolean(v)),
      license: firstText(node, 'rights') ?? firstText(node, 'useLimitation'), bbox,
      updatedAt: firstText(node, 'modified') ?? firstText(node, 'dateStamp'), distributions,
      downloadUrl: distributions.find((d) => d.protocol === 'HTTP')?.url,
      serviceUri: distributions.find((d) => ['WFS', 'WMS'].includes(d.protocol))?.url, format: 'CSW' }];
  });
}
