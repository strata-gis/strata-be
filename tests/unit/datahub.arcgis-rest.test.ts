import { describe, expect, it, vi } from 'vitest';
import { createArcgisRestClient } from '../../src/modules/datahub/connectors/arcgis-rest.connector.js';

const layerUrl = 'https://arcgis.example.test/rest/services/territorio/pai/MapServer/1';
const envelope = { kind: 'envelope' as const, bbox: [500_000, 5_000_000, 502_000, 5_002_000] as [number, number, number, number] };

describe('ArcGIS REST client', () => {
  it('checks presence with attributes only, exact intersects and pages past the transfer limit', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ status: 200, text: JSON.stringify({ features: [{ attributes: { LEGENDA_PAI: 111 } }], exceededTransferLimit: true }) })
      .mockResolvedValueOnce({ status: 200, text: JSON.stringify({ features: [{ attributes: { LEGENDA_PAI: 112 } }] }) });
    const result = await createArcgisRestClient({ request }).presence({ layerUrl, geometry: envelope, srid: 32632, outFields: ['LEGENDA_PAI'] });
    expect(result).toEqual({ count: 2, attributes: [{ LEGENDA_PAI: 111 }, { LEGENDA_PAI: 112 }], truncated: false });
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe(`${layerUrl}/query`);
    const body = new URLSearchParams(options.body);
    expect(Object.fromEntries(body)).toMatchObject({ returnGeometry: 'false', spatialRel: 'esriSpatialRelIntersects', inSR: '32632',
      geometryType: 'esriGeometryEnvelope', geometry: '500000,5000000,502000,5002000', outFields: 'LEGENDA_PAI', resultOffset: '0' });
    expect(new URLSearchParams(request.mock.calls[1]![1].body).get('resultOffset')).toBe('1');
  });

  it('sends an exact polygon and asks for simplified GeoJSON geometries', async () => {
    const request = vi.fn(async () => ({ status: 200, text: JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: null }] }) }));
    const rings = [[[0, 0], [10, 0], [10, 10], [0, 0]]];
    const result = await createArcgisRestClient({ request }).features({ layerUrl, geometry: { kind: 'polygon', rings }, srid: 32632, outFields: [] },
      { maxAllowableOffset: 5 });
    expect(result.collection.features).toHaveLength(1);
    const body = new URLSearchParams(request.mock.calls[0]![1].body);
    expect(Object.fromEntries(body)).toMatchObject({ f: 'geojson', geometryType: 'esriGeometryPolygon', outSR: '32632', maxAllowableOffset: '5', outFields: '*' });
    expect(JSON.parse(body.get('geometry')!)).toEqual({ rings });
  });

  it('turns ArcGIS errors returned with HTTP 200 into failures, never into "no features"', async () => {
    const request = vi.fn(async () => ({ status: 200, text: JSON.stringify({ error: { code: 400, message: 'Invalid query' } }) }));
    await expect(createArcgisRestClient({ request }).presence({ layerUrl, geometry: envelope, srid: 32632, outFields: [] }))
      .rejects.toMatchObject({ code: 'arcgis_query_failed' });
    const html = vi.fn(async () => ({ status: 200, text: '<html>maintenance</html>' }));
    await expect(createArcgisRestClient({ request: html }).presence({ layerUrl, geometry: envelope, srid: 32632, outFields: [] }))
      .rejects.toMatchObject({ code: 'arcgis_invalid_response' });
  });
});
