import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectGisFiles } from '../../src/modules/discovery/discovery.gdal.js';
import { verifyObservedExtents } from '../../src/modules/discovery/discovery.observed-extent.js';
const exec = promisify(execFile);
const temporary: string[] = [];
beforeAll(async () => { await exec('ogrinfo', ['--version']); await exec('gdalinfo', ['--version']); });
afterEach(async () => { for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }); });
describe('mandatory GDAL format gate', () => {
  it('reads native projected CRS from the actual GeoPackage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-gdal-test-')); temporary.push(root);
    const source = join(root, 'synthetic.geojson');
    await writeFile(source, JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { label: 'Synthetic' }, geometry: { type: 'Point', coordinates: [1.5, 1.5] } }] }));
    const target = join(root, 'projected.gpkg');
    await exec('ogr2ogr', ['-f', 'GPKG', '-t_srs', 'EPSG:3857', target, source]);
    const result = await inspectGisFiles([{ path: target, name: 'projected.gpkg', sizeBytes: 0, sha256: 'synthetic' }]);
    expect(result[0]).toMatchObject({ nativeCrs: 'EPSG:3857', readable: true, featureCount: 1 });
    expect(result[0]!.extent[0]).toBeGreaterThan(100_000);
    await verifyObservedExtents(result, [1, 1, 2, 2]);
    expect(result[0]!.nativeCrs).toBe('EPSG:3857');
    expect(result[0]!.observedGeographicExtent![0]).toBeCloseTo(1.5);
    await expect(verifyObservedExtents(result, [10, 10, 11, 11])).rejects.toThrow('geographically incompatible');
  });
  it('retains distinct native CRSs for sublayers in one GeoPackage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-mixed-crs-')); temporary.push(root);
    const source = join(root, 'synthetic.geojson');
    await writeFile(source, JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1.5, 1.5] } }] }));
    const target = join(root, 'mixed.gpkg');
    await exec('ogr2ogr', ['-f', 'GPKG', '-nln', 'geographic', target, source]);
    await exec('ogr2ogr', ['-update', '-f', 'GPKG', '-nln', 'projected', '-t_srs', 'EPSG:3857', target, source]);
    const layers = await inspectGisFiles([{ path: target, name: 'mixed.gpkg', sizeBytes: 0, sha256: 'synthetic' }]);
    expect(layers.map((layer) => layer.nativeCrs).sort()).toEqual(['EPSG:3857', 'EPSG:4326']);
    expect(layers.every((layer) => layer.featureCount === 1)).toBe(true);
  });
  it('rejects corrupt datasets, even if their filename is a supported format', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-gdal-test-')); temporary.push(root);
    const path = join(root, 'corrupt.gpkg');
    await writeFile(path, 'SQLite format 3\0 this is not a database');
    await expect(inspectGisFiles([{ path, name: 'corrupt.gpkg', sizeBytes: 39, sha256: 'synthetic' }])).rejects.toThrow();
  });
});
