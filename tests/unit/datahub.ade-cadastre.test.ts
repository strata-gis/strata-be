import { describe, expect, it, vi } from 'vitest';
import { createAdeCadastreClient, tiles } from '../../src/modules/datahub/connectors/ade-cadastre.connector.js';
import { isCadastreRejection, parcelReference, parseCadastralGml, sheetReference } from '../../src/modules/datahub/connectors/ade-cadastre.gml.js';

// Synthetic GML shaped like the AdE MapServer output (lat lon axis order). Not real parcels.
function gml(kind: 'CadastralZoning' | 'CadastralParcel', items: Array<{ ref: string; label: string; box: [number, number, number, number] }>) {
  const refTag = kind === 'CadastralZoning' ? 'NATIONALCADASTRALZONINGREFERENCE' : 'NATIONALCADASTRALREFERENCE';
  const members = items.map(({ ref, label, box: [w, s, e, n] }) => `<wfs:member><CP:${kind} gml:id="${kind}.${ref}"><CP:msGeometry>
    <gml:Polygon srsName="urn:ogc:def:crs:EPSG::6706"><gml:exterior><gml:LinearRing><gml:posList srsDimension="2">${s} ${w} ${s} ${e} ${n} ${e} ${n} ${w} ${s} ${w}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>
    </CP:msGeometry><CP:LABEL>${label}</CP:LABEL><CP:${refTag}>${ref}</CP:${refTag}><CP:ADMINISTRATIVEUNIT>Z999</CP:ADMINISTRATIVEUNIT></CP:${kind}></wfs:member>`).join('');
  return `<?xml version="1.0"?><wfs:FeatureCollection xmlns:CP="x" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:wfs="http://www.opengis.net/wfs/2.0">${members}</wfs:FeatureCollection>`;
}

describe('AdE cadastre GML and references', () => {
  it('builds national references for fogli and particelle', () => {
    expect(sheetReference('z999', '12')).toBe('Z999_001200'); // like the real F205_038900 (foglio 389)
    expect(sheetReference('Z999', '65a')).toBe('Z999_0065A0');
    expect(sheetReference('Z999', '7', 'B')).toBe('Z999B000700');
    expect(parcelReference('Z999_001200', '345')).toBe('Z999_001200.345');
    expect(() => sheetReference('Z999', 'x1')).toThrow(/foglio/);
  });

  it('parses polygons swapping lat/lon to lon/lat and reads the attributes', () => {
    const [sheet] = parseCadastralGml(gml('CadastralZoning', [{ ref: 'Z999_001200', label: '12', box: [9.1, 45.1, 9.2, 45.2] }]));
    expect(sheet).toMatchObject({ reference: 'Z999_001200', label: '12', administrativeUnit: 'Z999', bbox: [9.1, 45.1, 9.2, 45.2] });
    expect(sheet!.polygons[0]![0]![0]).toEqual([9.1, 45.1]);
  });

  it('recognizes the proxy rejection that arrives with HTTP 200', () => {
    expect(isCadastreRejection('<html><body>Richiesta non valida</body></html>')).toBe(true);
    expect(isCadastreRejection(gml('CadastralParcel', []))).toBe(false);
  });

  it('orders tiles from the centre outwards', () => {
    const result = tiles([0, 0, 0.3, 0.18], [0.06, 0.1]);
    expect(result).toHaveLength(9);
    expect(result[0]).toEqual([0.1, 0.06, 0.2, 0.12]);
  });
});

describe('AdE cadastre client', () => {
  const municipality: [number, number, number, number] = [9.0, 45.0, 9.2, 45.12];

  it('finds a parcel through its foglio, retrying rejected calls with a new URL and caching the sheet index', async () => {
    const urls: string[] = [];
    let rejected = false;
    const fetchText = vi.fn(async (url: string) => {
      urls.push(url);
      const type = new URL(url).searchParams.get('typeNames');
      if (type === 'CP:CadastralZoning') {
        if (!rejected) { rejected = true; return { status: 200, text: 'Richiesta non valida' }; }
        return { status: 200, text: gml('CadastralZoning', [{ ref: 'Z999_001200', label: '12', box: [9.05, 45.05, 9.06, 45.06] }]) };
      }
      return { status: 200, text: gml('CadastralParcel', [{ ref: 'Z999_001200.345', label: '345', box: [9.051, 45.051, 9.052, 45.052] },
        { ref: 'Z999_001200.346', label: '346', box: [9.052, 45.051, 9.053, 45.052] }]) };
    });
    const store = new Map<string, unknown>();
    const cache = { get: vi.fn(async (key: string) => (store.get(key) as never) ?? null), put: vi.fn(async (key: string, value: unknown) => { store.set(key, value); }) };
    const client = createAdeCadastreClient({ fetchText, cache, retryDelayMs: 0 });

    const result = await client.findParcel({ belfiore: 'Z999', municipalityBbox: municipality, sheet: '12', parcel: '345' });
    expect(result.parcel).toMatchObject({ reference: 'Z999_001200.345', label: '345' });
    expect(new URL(urls[0]!).searchParams.get('_')).not.toBe(new URL(urls[1]!).searchParams.get('_'));
    expect(new URL(urls[0]!).searchParams.get('bbox')).toMatch(/urn:ogc:def:crs:EPSG::6706$/u);

    const calls = fetchText.mock.calls.length;
    await client.findParcel({ belfiore: 'Z999', municipalityBbox: municipality, sheet: '12', parcel: '346' });
    expect(fetchText.mock.calls.slice(calls).every(([url]) => new URL(url).searchParams.get('typeNames') === 'CP:CadastralParcel')).toBe(true);
  });

  it('fails explicitly when the foglio or the particella does not exist', async () => {
    const fetchText = vi.fn(async (url: string) => ({ status: 200, text: new URL(url).searchParams.get('typeNames') === 'CP:CadastralZoning'
      ? gml('CadastralZoning', [{ ref: 'Z999_001200', label: '12', box: [9.05, 45.05, 9.06, 45.06] }]) : gml('CadastralParcel', []) }));
    const client = createAdeCadastreClient({ fetchText, retryDelayMs: 0 });
    await expect(client.findParcel({ belfiore: 'Z999', municipalityBbox: municipality, sheet: '99', parcel: '1' }))
      .rejects.toMatchObject({ code: 'cadastre_sheet_not_found' });
    await expect(client.findParcel({ belfiore: 'Z999', municipalityBbox: municipality, sheet: '12', parcel: '999' }))
      .rejects.toMatchObject({ code: 'cadastre_parcel_not_found' });
  });

  it('gives up after three rejected attempts', async () => {
    const fetchText = vi.fn(async () => ({ status: 200, text: 'Richiesta non valida' }));
    await expect(createAdeCadastreClient({ fetchText, retryDelayMs: 0 }).findParcel({ belfiore: 'Z999', municipalityBbox: municipality, sheet: '1', parcel: '1' }))
      .rejects.toMatchObject({ code: 'cadastre_unavailable' });
    expect(fetchText).toHaveBeenCalledTimes(3);
  });
});
