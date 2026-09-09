import { beforeAll, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const http = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/public-http.js', () => ({ publicMetadata: http }));
import { wfsFeatureStream } from '../../src/modules/discovery/discovery.wfs-stream.js';
import { validateWfsGeometry } from '../../src/modules/discovery/discovery.wfs-crs.js';
const exec = promisify(execFile);
beforeAll(async () => { await exec('gdaltransform', ['--version']); });
const bbox: [number, number, number, number] = [0, 40, 1, 41];
async function read(coordinates: number[][], nativeCrs?: string) {
  http.mockResolvedValue({ status: 200, text: JSON.stringify({ type: 'FeatureCollection', numberMatched: coordinates.length,
    numberReturned: coordinates.length, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:CRS::84' } },
    features: coordinates.map((point, id) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: point } })) }) });
  const wfs = wfsFeatureStream('https://example.test/wfs', 'synthetic', bbox, new AbortController().signal, { nativeCrs });
  let content = ''; for await (const chunk of wfs.stream) content += chunk;
  return { data: JSON.parse(content), summary: wfs.summary };
}
it('preserves complete BBOX results that intersect the verified reprojected filter envelope', async () => {
  const edge = [0.5, 41.005];
  expect(() => validateWfsGeometry({ type: 'Point', coordinates: edge }, bbox)).toThrow('outside');
  const result = await read([[0.5, 40.5], edge], 'urn:ogc:def:crs:EPSG::32631');
  expect(result.data.features).toHaveLength(2);
  expect(result.data.features[1].geometry.coordinates).toEqual(edge);
  expect(result.summary).toMatchObject({ featureCount: 2, numberMatched: 2, truncated: false,
    filterNativeCrs: 'EPSG:32631', envelopeOnlyFeatures: 1 });
  expect(result.summary.filterEnvelope[3]).toBeGreaterThan(edge[1]!);
});
it('keeps strict filtering without a declared CRS and rejects distant or swapped geometries', async () => {
  await expect(read([[0.5, 41.005]])).rejects.toThrow('outside');
  await expect(read([[0.5, 50]], 'EPSG:32631')).rejects.toThrow('outside');
  await expect(read([[40.5, 0.5]], 'EPSG:32631')).rejects.toThrow('outside');
  await expect(read([[0.5, 40.5]], 'provider:unknown')).rejects.toThrow('not recognized');
  await expect(read([[0.5, 40.5]], 'EPSG:4978')).rejects.toThrow('2D geographic or projected');
});
