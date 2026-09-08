import { describe, expect, it } from 'vitest';
import { buildDiscoveryKit, createStoreZip } from '../../src/modules/discovery/discovery.packager.js';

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
    const asString = zip.toString('utf8');
    expect(asString).toContain('manifest.json');
    expect(asString).toContain('provenance.json');
    expect(asString).toContain('layers/boundaries.geojson');
    expect(createStoreZip([{ name: 'a.txt', data: Buffer.from('ok') }])[0]).toBe(0x50);
  });
});
