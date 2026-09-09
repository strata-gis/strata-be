import { asBbox } from '../spatial.js';
import { ckanGeography, observationPeriod } from './catalog-geography.js';
import { ckanDatasetUri } from './catalog-identity.js';
import { array, distribution, object, string, type Distribution, type HarvestedRecord } from './catalog.types.js';
export function parseCkanPackages(payload: unknown, endpointUrl?: string): HarvestedRecord[] {
  const root = object(payload);
  return array(object(root.result).results ?? root.results).flatMap((row): HarvestedRecord[] => {
    const record = object(row);
    const externalId = string(record.id ?? record.name);
    const title = string(record.title ?? record.name);
    if (!externalId || !title) return [];
    const distributions = array(record.resources).flatMap((item, index): Distribution[] => {
      const resource = object(item);
      const d = distribution(resource.url, resource.format, string(resource.id) ?? String(index));
      if (!d) return [];
      return [{ ...d, estimatedBytes: typeof resource.size === 'number' && resource.size > 0 ? resource.size : undefined }];
    });
    const geography = ckanGeography(record);
    return [{ externalId, title, datasetUri: ckanDatasetUri(record, endpointUrl), description: string(record.notes),
      keywords: array(record.tags).map((t) => string(object(t).name)).filter((v): v is string => Boolean(v)),
      format: distributions[0]?.format ?? 'CKAN', distributions, ...geography,
      license: string(record.license_id ?? record.license_title), metadataUpdatedAt: string(record.metadata_modified),
      observationPeriod: observationPeriod(record.temporal_coverage),
      downloadUrl: distributions.find((d) => d.protocol === 'HTTP')?.url,
      serviceUri: distributions.find((d) => ['WFS', 'WMS'].includes(d.protocol))?.url }];
  });
}
export function parseStacItems(payload: unknown): HarvestedRecord[] {
  const root = object(payload);
  return array(root.features ?? root.items).flatMap((row): HarvestedRecord[] => {
    const record = object(row);
    const properties = object(record.properties);
    const id = string(record.id);
    if (!id) return [];
    const distributions = Object.entries(object(record.assets)).flatMap(([key, value]): Distribution[] => {
      const asset = object(value);
      const alternate = object(object(asset.alternate).https);
      const href = string(alternate.href ?? asset.href);
      const d = distribution(href, asset.type, key) ?? (href?.startsWith('s3://')
        ? { id: key, url: href, protocol: 'REFERENCE' as const, format: string(asset.type) } : undefined);
      if (!d) return [];
      const roles = array(asset.roles);
      return [{ ...d, protocol: roles.includes('thumbnail') || roles.includes('metadata') ? 'REFERENCE' : d.protocol,
        originalUrl: string(asset.href), access: array(alternate['auth:refs'] ?? asset['auth:refs']).length ? 'authentication_required' : undefined,
        estimatedBytes: typeof asset['file:size'] === 'number' ? asset['file:size'] : undefined,
        nativeCrs: string(asset['proj:code'] ?? properties['proj:code']) ?? (typeof (asset['proj:epsg'] ?? properties['proj:epsg']) === 'number'
          ? `EPSG:${asset['proj:epsg'] ?? properties['proj:epsg']}` : undefined) }];
    });
    return [{ externalId: `${string(record.collection) ?? 'item'}:${id}`,
      title: string(properties.title) ?? id, description: string(properties.description),
      keywords: [string(record.collection), ...array(properties.keywords).map(string)].filter((v): v is string => Boolean(v)),
      bbox: asBbox(record.bbox), license: string(record.license ?? properties.license),
      updatedAt: string(properties.datetime ?? properties.end_datetime),
      observationPeriod: observationPeriod([{ start: properties.start_datetime ?? properties.datetime, end: properties.end_datetime ?? properties.datetime }]),
      metadataUpdatedAt: string(properties.updated),
      resolutionMeters: typeof properties.gsd === 'number' && properties.gsd > 0 ? properties.gsd : undefined,
      distributions, format: distributions[0]?.format ?? 'STAC',
      downloadUrl: distributions.find((d) => d.protocol === 'HTTP')?.url }];
  });
}
