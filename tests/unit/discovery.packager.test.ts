import { describe, expect, it } from 'vitest';
import { readZipEntries } from '../../src/core/zip.js';
import { buildDiscoveryKit, createStoreZip } from '../../src/modules/discovery/discovery.packager.js';
import { inspectDiscoveryKit } from '../../src/modules/discovery/qgis-kit.js';

describe('discovery packager', () => {
  it('writes a valid ZIP with kit metadata files', () => {
    const zip = buildDiscoveryKit({
      workflow: 'inquadramento',
      targetCrs: 'EPSG:25832',
      bbox: [9, 44, 10, 45],
      layers: [{
        title: 'Boundaries',
        format: 'geojson',
        data: Buffer.from('{"type":"FeatureCollection","features":[]}'),
        sourceId: 'source-1',
        license: 'IODL-2.0',
        attribution: 'Regione',
        trustLevel: 'official',
        serviceUri: 'https://example.test/wfs',
      }],
    });
    expect(zip.subarray(0, 2).equals(Buffer.from([0x50, 0x4b]))).toBe(true);
    const names = readZipEntries(zip).map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining([
      'manifest.json',
      'provenance.json',
      'layers/boundaries.geojson',
    ]));
    const report = inspectDiscoveryKit(zip);
    expect(report.layers[0]).toMatchObject({ kind: 'geojson', featureCount: 0, issues: ['empty_layer'] });
    expect(createStoreZip([{ name: 'a.txt', data: Buffer.from('ok') }])[0]).toBe(0x50);
  });
});
