import { describe, expect, it, vi } from 'vitest';
import { parseCswRecords, parseWfsTypeNames, parseStacItems } from '../../src/modules/datahub/connectors/catalog-harvest.js';
import { createHarvestService } from '../../src/modules/datahub/harvest.service.js';
import { isPublicAddress, publicUrl } from '../../src/core/public-http.js';
describe('catalog normalization and acquisition state', () => {
  it('keeps XML fields scoped to the record and rejects entity expansion', () => {
    const records = parseCswRecords('<GetRecordsResponse><SearchResults><Record><identifier>a</identifier><title>A &amp; B</title></Record><Record><identifier>b</identifier><title>B</title><abstract>only B</abstract><references scheme="download">https://example.test/b.zip</references></Record></SearchResults></GetRecordsResponse>');
    expect(records[0]).toMatchObject({ externalId: 'a', title: 'A & B', distributions: [] });
    expect(records[0]?.description).toBeUndefined();
    expect(records[1]).toMatchObject({ externalId: 'b', description: 'only B', downloadUrl: 'https://example.test/b.zip' });
    expect(() => parseWfsTypeNames('<!DOCTYPE a [<!ENTITY b SYSTEM "file:///etc/passwd">]><a>&b;</a>')).toThrow(/entities/u);
    expect(() => parseWfsTypeNames('<a>')).toThrow(/Invalid/u);
  });
  it('preserves advertised WFS title, identifier, extent and CRS', () => {
    const [record] = parseWfsTypeNames('<WFS_Capabilities><FeatureTypeList><FeatureType><Name>ns:trees</Name><Title>Censimento arboreo</Title><DefaultCRS>EPSG:25832</DefaultCRS><WGS84BoundingBox><LowerCorner>1 1</LowerCorner><UpperCorner>2 2</UpperCorner></WGS84BoundingBox></FeatureType></FeatureTypeList></WFS_Capabilities>', 'https://example.test/wfs');
    expect(record).toMatchObject({ externalId: 'ns:trees', title: 'Censimento arboreo', bbox: [1, 1, 2, 2],
      distributions: [{ protocol: 'WFS', typeName: 'ns:trees', nativeCrs: 'EPSG:25832' }] });
  });
  it('retains every STAC asset and never treats self links or thumbnails as data', () => {
    const [record] = parseStacItems({ features: [{ id: 'a', collection: 'b', assets: {
      data: { href: 'https://example.test/a.tif', type: 'image/tiff' },
      thumb: { href: 'https://example.test/thumbnail.tif', roles: ['thumbnail'] },
    }, links: [{ rel: 'self', href: 'https://example.test/catalog/a' }] }] });
    expect(record?.distributions?.map((d) => d.protocol)).toEqual(['HTTP', 'REFERENCE']);
    expect(record?.serviceUri).toBeUndefined();
  });
  it('paginates CKAN, deduplicates and records an acquired empty catalog', async () => {
    const repo = { findHarvestableEndpoint: vi.fn().mockResolvedValue({ id: 'ep', dataSourceId: 'src', protocol: 'CKAN', url: 'https://example.test/api/3' }),
      upsertCatalogRecord: vi.fn(), findHarvest: vi.fn(), claimHarvest: vi.fn().mockResolvedValue({ count: 1 }), finishHarvest: vi.fn() };
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ result: { count: 2, results: [{ id: 'a', title: 'A' }] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { count: 2, results: [{ id: 'b', title: 'B' }] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { count: 0, results: [] } })));
    const harvest = createHarvestService({ repo, fetcher });
    await harvest.processHarvest({ endpointId: 'ep', query: 'must not scope the shared harvest' });
    expect(String(fetcher.mock.calls[1]![0])).toContain('start=1');
    expect(repo.upsertCatalogRecord).toHaveBeenCalledTimes(2);
    await harvest.processHarvest({ endpointId: 'ep' });
    expect(repo.finishHarvest).toHaveBeenLastCalledWith('ep', expect.objectContaining({ status: 'SUCCEEDED', recordCount: 0 }));
  });
  it('retains authenticated STAC alternatives and their native CRS as references', () => {
    const [record] = parseStacItems({ features: [{ id: 'scene', assets: {
      band: { href: 's3://public-bucket/band.jp2', type: 'image/jp2', 'proj:code': 'EPSG:32632',
        alternate: { https: { href: 'https://example.test/band.jp2', 'auth:refs': ['oidc'] } } },
    } }] });
    expect(record?.distributions?.[0]).toMatchObject({ url: 'https://example.test/band.jp2', originalUrl: 's3://public-bucket/band.jp2',
      access: 'authentication_required', nativeCrs: 'EPSG:32632', protocol: 'REFERENCE' });
  });
  it('rejects private, mapped and reserved addresses and credentials in URLs', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '2001:db8::1', '100.64.1.1']) expect(isPublicAddress(address)).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(() => publicUrl('https://user:pass@example.test/')).toThrow();
  });
});
