import { createStoreZip } from '../../core/zip.js';

export { createStoreZip } from '../../core/zip.js';
export type { ZipEntry } from '../../core/zip.js';

export function buildDiscoveryKit(input: {
  workflow: string;
  targetCrs: string;
  bbox?: [number, number, number, number] | null;
  layers: Array<{ title: string; format: 'geojson' | 'zip'; data: Buffer; sourceId: string; license: string; attribution: string; trustLevel: string; serviceUri: string }>;
}): Buffer {
  const files = input.layers.map((layer) => ({
    name: kitFileName(layer.title, layer.format),
    data: layer.data,
  }));
  files.push({
    name: 'manifest.json',
    data: Buffer.from(JSON.stringify({
      workflow: input.workflow,
      targetCrs: input.targetCrs,
      bbox: input.bbox ?? null,
      layerCount: input.layers.length,
      nativeCrs: 'EPSG:4326',
    })),
  });
  files.push({
    name: 'provenance.json',
    data: Buffer.from(JSON.stringify(input.layers.map((layer) => ({
      title: layer.title,
      sourceId: layer.sourceId,
      license: layer.license,
      attribution: layer.attribution,
      trustLevel: layer.trustLevel,
      serviceUri: layer.serviceUri,
    })))),
  });
  files.push({
    name: 'README.md',
    data: Buffer.from([
      '# Strata discovery kit',
      '',
      `Workflow: ${input.workflow}`,
      `Native layer CRS: EPSG:4326 (RFC 7946 GeoJSON / WFS extract)`,
      `Project target CRS: ${input.targetCrs}`,
      '',
      'In QGIS: Layer → Add Layer → Add Vector Layer, then select files under layers/.',
      'GeoJSON opens directly. Nested `.zip` files open when they contain a shapefile (.shp/.shx/.dbf).',
      `If the project CRS is not EPSG:4326, reproject or set the layer CRS to ${input.targetCrs}.`,
      '',
    ].join('\n')),
  });
  return createStoreZip(files);
}

export function kitFileName(title: string, format: 'geojson' | 'zip'): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 48) || 'layer';
  return `layers/${slug}.${format === 'zip' ? 'zip' : 'geojson'}`;
}
