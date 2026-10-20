import { describe, expect, it, vi } from 'vitest';
import { createWfsConnector, validateBbox, wfsBboxParam } from '../../src/modules/datahub/connectors/wfs.connector.js';

describe('generic WFS connector', () => {
  it('validates ordered EPSG:4326 bbox coordinates', () => {
    expect(validateBbox([9, 45, 10, 46])).toEqual([9, 45, 10, 46]);
    expect(() => validateBbox([10, 45, 9, 46])).toThrow('bbox');
    expect(() => validateBbox([-181, 45, 9, 46])).toThrow('bbox');
  });

  it('returns deterministic fake GeoJSON without network access', async () => {
    const connector = createWfsConnector('local-test://regional-wfs');
    const input = { typeName: 'boundaries', bbox: [9, 45, 10, 46] as [number, number, number, number] };
    expect(await connector.extract(input)).toEqual(await connector.extract(input));
    expect((await connector.extract(input)).features[0]).toMatchObject({
      type: 'Feature',
      properties: { source: 'deterministic-wfs-test', typeName: 'boundaries' },
    });
  });

  it('pages standard WFS 2 GetFeature requests until a short page', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        type: 'FeatureCollection',
        features: [{ id: 1 }, { id: 2 }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        type: 'FeatureCollection',
        features: [{ id: 3 }],
      }), { status: 200 }));
    const result = await createWfsConnector('https://example.test/wfs', fetcher).extract({
      typeName: 'roads',
      bbox: [9, 45, 10, 46],
      pageSize: 2,
    });
    expect(result.features).toHaveLength(3);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(fetcher.mock.calls[1]![0] as URL).searchParams.get('startIndex')).toBe('2');
  });

  it('sends the bbox latitude first in the URN form that ArcGIS and GeoServer both honour', async () => {
    expect(wfsBboxParam([9, 45, 10, 46])).toBe('45,9,46,10,urn:ogc:def:crs:EPSG::4326');
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), { status: 200 }));
    const result = await createWfsConnector('https://example.test/wfs', fetcher).extractWithDiagnostics({ typeName: 'x', bbox: [9, 45, 10, 46] });
    expect(new URL(fetcher.mock.calls[0]![0] as unknown as URL).searchParams.get('bbox')).toBe('45,9,46,10,urn:ogc:def:crs:EPSG::4326');
    expect(result.diagnostics).toMatchObject({ emptyResultUnverified: true, pages: 1 });
  });

  it('falls back to the GEOJSON format name when an ArcGIS server rejects application/json', async () => {
    const exception = '<?xml version="1.0"?><ows:ExceptionReport><ows:Exception exceptionCode="InvalidParameterValue" locator="outputFormat"/></ows:ExceptionReport>';
    const fetcher = vi.fn(async (url: URL) => (url.searchParams.get('outputFormat') === 'GEOJSON'
      ? new Response(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { CODICE: 'A' } }] }), { status: 200 })
      : new Response(exception, { status: 400 })));
    const connector = createWfsConnector('https://arcgis.example.test/WFSServer', fetcher as never);
    const result = await connector.extractWithDiagnostics({ typeName: 'pai', bbox: [9, 45, 10, 46] });
    expect(result.features).toHaveLength(1);
    expect(result.diagnostics.outputFormat).toBe('GEOJSON');
    await connector.extract({ typeName: 'pai', bbox: [9, 45, 10, 46] });
    expect(fetcher.mock.calls.slice(2).map(([url]) => (url as URL).searchParams.get('outputFormat'))).toEqual(['GEOJSON']);
  });

  it('adds sortBy when paging, as GeoServer requires with startIndex', async () => {
    const page = (ids: number[]) => new Response(JSON.stringify({ type: 'FeatureCollection',
      features: ids.map((id) => ({ type: 'Feature', properties: { ogc_fid: id, scen: 'H' } })) }), { status: 200 });
    const fetcher = vi.fn().mockResolvedValueOnce(page([1, 2])).mockResolvedValueOnce(page([3]));
    await createWfsConnector('https://geoserver.example.test/ows', fetcher).extract({ typeName: 'pgra', bbox: [9, 45, 10, 46], pageSize: 2 });
    const first = new URL(fetcher.mock.calls[0]![0] as URL).searchParams;
    const second = new URL(fetcher.mock.calls[1]![0] as URL).searchParams;
    expect(first.get('startIndex')).toBeNull();
    expect(second.get('startIndex')).toBe('2');
    expect(second.get('sortBy')).toBe('ogc_fid');
  });
});

