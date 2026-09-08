import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMPTY_ZIP } from '../../src/modules/datahub/connectors/http-zip.connector.js';
import { createPointShapefileZip } from '../../src/modules/datahub/connectors/shapefile-zip.js';
import { createWfsConnector } from '../../src/modules/datahub/connectors/wfs.connector.js';
import { buildDiscoveryKit, createStoreZip } from '../../src/modules/discovery/discovery.packager.js';
import { inspectDiscoveryKit, inspectLayerZip } from '../../src/modules/discovery/qgis-kit.js';

const sampleFeature = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { name: 'Bologna' },
    geometry: { type: 'Point', coordinates: [11.35, 44.5] },
  }],
};

function geojsonKit(crs = 'EPSG:25832') {
  return buildDiscoveryKit({
    workflow: 'inquadramento',
    targetCrs: crs,
    bbox: [11.2, 44.4, 11.5, 44.6],
    layers: [{
      title: 'Boundaries',
      format: 'geojson',
      data: Buffer.from(JSON.stringify(sampleFeature)),
      sourceId: 'source-1',
      license: 'IODL-2.0',
      attribution: 'Regione',
      trustLevel: 'official',
      serviceUri: 'https://example.test/wfs',
    }],
  });
}

describe('QGIS kit contract', () => {
  it('unpacks a discovery kit that QGIS can add as GeoJSON layers', () => {
    const report = inspectDiscoveryKit(geojsonKit());
    expect(report.entries).toEqual(expect.arrayContaining([
      'layers/boundaries.geojson',
      'manifest.json',
      'provenance.json',
      'README.md',
    ]));
    expect(report.qgisOpenable).toBe(true);
    expect(report.reprojectionRequired).toBe(true);
    expect(report.manifest).toMatchObject({ targetCrs: 'EPSG:25832', nativeCrs: 'EPSG:4326' });
    expect(report.layers[0]).toMatchObject({
      kind: 'geojson',
      featureCount: 1,
      geometryType: 'Point',
      crs: 'EPSG:4326',
      qgisOpenable: true,
    });
  });

  it('accepts a nested shapefile ZIP the way QGIS Add Vector Layer does', () => {
    const nested = createPointShapefileZip({ name: 'cadastre', x: 9.5, y: 45.5 });
    expect(inspectLayerZip('layers/cadastre.zip', nested)).toMatchObject({
      kind: 'shapefile_zip',
      qgisOpenable: true,
      issues: [],
    });
    const kit = buildDiscoveryKit({
      workflow: 'fotovoltaico',
      targetCrs: 'EPSG:25832',
      layers: [{
        title: 'Cadastre',
        format: 'zip',
        data: nested,
        sourceId: 'ade-1',
        license: 'CC-BY-4.0',
        attribution: 'AdE',
        trustLevel: 'official',
        serviceUri: 'https://example.test/cadastre.zip',
      }],
    });
    const report = inspectDiscoveryKit(kit);
    expect(report.qgisOpenable).toBe(true);
    expect(report.layers[0]?.kind).toBe('shapefile_zip');
  });

  it('rejects an empty ZIP as not a QGIS layer', () => {
    expect(inspectLayerZip('empty.zip', EMPTY_ZIP)).toMatchObject({
      kind: 'empty_zip',
      qgisOpenable: false,
      issues: ['empty_archive'],
    });
  });

  it('round-trips WFS test GeoJSON into an openable kit', async () => {
    const extracted = await createWfsConnector('local-test://emilia-wfs').extract({
      typeName: 'boundaries',
      bbox: [11.2, 44.4, 11.5, 44.6],
    });
    const kit = buildDiscoveryKit({
      workflow: 'inquadramento',
      targetCrs: 'EPSG:25832',
      bbox: [11.2, 44.4, 11.5, 44.6],
      layers: [{
        title: 'Emilia WFS',
        format: 'geojson',
        data: Buffer.from(JSON.stringify(extracted)),
        sourceId: 'emilia',
        license: 'CC-BY-4.0',
        attribution: 'Regione',
        trustLevel: 'official',
        serviceUri: 'local-test://emilia-wfs',
      }],
    });
    const layer = inspectDiscoveryKit(kit).layers[0];
    expect(layer).toMatchObject({ kind: 'geojson', featureCount: 1, geometryType: 'Point', qgisOpenable: true });
    expect(extracted.features[0]).toMatchObject({
      geometry: { type: 'Point', coordinates: [11.35, 44.5] },
    });
  });

  it('is readable by Python zipfile (independent CRC/central-directory check)', () => {
    const zip = geojsonKit();
    const dir = mkdtempSync(join(tmpdir(), 'strata-kit-'));
    const zipPath = join(dir, 'kit.zip');
    writeFileSync(zipPath, zip);
    const listing = execFileSync('python3', ['-c', [
      'import json, zipfile, sys',
      'z = zipfile.ZipFile(sys.argv[1])',
      'z.testzip()',
      'print(json.dumps(z.namelist()))',
    ].join('\n'), zipPath], { encoding: 'utf8' });
    expect(JSON.parse(listing)).toEqual(expect.arrayContaining([
      'layers/boundaries.geojson',
      'manifest.json',
    ]));
    expect(createStoreZip([{ name: 'ok.txt', data: Buffer.from('ok') }])[0]).toBe(0x50);
  });

  it('is readable by GDAL/OGR the same way QGIS adds a vector layer', () => {
    let ogrinfo: string;
    try {
      ogrinfo = execFileSync('ogrinfo', ['--version'], { encoding: 'utf8' });
    } catch {
      return;
    }
    expect(ogrinfo).toMatch(/GDAL/i);
    const dir = mkdtempSync(join(tmpdir(), 'strata-ogr-'));
    const kitPath = join(dir, 'kit.zip');
    const shapePath = join(dir, 'cadastre.zip');
    writeFileSync(kitPath, geojsonKit());
    writeFileSync(shapePath, createPointShapefileZip({ name: 'cadastre', x: 9.5, y: 45.5 }));
    const geojson = execFileSync('ogrinfo', ['-ro', '-al', '-so', `/vsizip/${kitPath}/layers/boundaries.geojson`], { encoding: 'utf8' });
    expect(geojson).toMatch(/GeoJSON/i);
    expect(geojson).toMatch(/Point/i);
    const shapefile = execFileSync('ogrinfo', ['-ro', '-al', '-so', `/vsizip/${shapePath}`], { encoding: 'utf8' });
    expect(shapefile).toMatch(/ESRI Shapefile/i);
    expect(shapefile).toMatch(/Point/i);
  });
});
