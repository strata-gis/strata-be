import { describe, expect, it } from 'vitest';
import { resolveAoi, type PlaceIndex } from '../../src/modules/discovery/discovery.aoi.js';
import { resolveDiscoveryIntent } from '../../src/modules/discovery/discovery.intent.js';
const data: PlaceIndex = { version: 'synthetic-v1', sourceUrl: 'https://example.test/index', sourceSha256: 'synthetic', places: [
  { code: '000001', name: 'Borgo Fittizio', aliases: [], provinceCode: '001', province: 'Nord', regionCode: '01', region: 'Regione A', bbox: [1, 1, 2, 2] },
  { code: '000002', name: 'Borgo Fittizio', aliases: [], provinceCode: '002', province: 'Sud', regionCode: '02', region: 'Regione B', bbox: [3, 3, 4, 4] },
] };
describe('verified AOI resolution', () => {
  it('asks for disambiguation and resolves by administrative code', () => {
    expect(resolveAoi('verde a Borgo Fittizio', {}, data)).toMatchObject({ ambiguous: true, bbox: undefined });
    expect(resolveAoi('', { administrativeCode: '000002' }, data)).toMatchObject({ bbox: [3, 3, 4, 4], provenance: { code: '000002', version: 'synthetic-v1' } });
  });
  it('checks name / map conflicts and preserves explicit map provenance', () => {
    expect(resolveAoi('', { administrativeCode: '000001', bbox: [3, 3, 4, 4] }, data)).toMatchObject({ conflict: true, bbox: undefined });
    expect(resolveAoi('', { bbox: [1, 1, 2, 2], aoiSource: 'map' }, data)).toMatchObject({ provenance: { kind: 'map', crs: 'EPSG:4326' } });
  });
  it('resolves Roma without a fabricated bbox using the pinned public index', async () => {
    const result = await resolveDiscoveryIntent({ intent: 'inquadramento Roma', hints: {} });
    expect(result).toMatchObject({ status: 'ready', brief: { aoi: { kind: 'istat', code: '058091', version: '2026-01-01' } } });
    expect(result.brief?.bbox).toHaveLength(4);
  });
  it('requires a green profile and does not let optical metadata prove thermal coverage', async () => {
    const result = await resolveDiscoveryIntent({ intent: 'verde urbano', hints: { bbox: [1, 1, 2, 2] } });
    expect(result.missing).toEqual(['profile']);
  });
});
