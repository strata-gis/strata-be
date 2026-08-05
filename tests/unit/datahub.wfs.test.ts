import { describe, expect, it, vi } from 'vitest';
import { createWfsConnector, validateBbox } from '../../src/modules/datahub/connectors/wfs.connector.js';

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
});
