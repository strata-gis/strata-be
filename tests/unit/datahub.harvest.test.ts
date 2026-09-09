import { describe, expect, it, vi } from 'vitest';
import {
  parseCkanPackages,
  parseCswRecords,
  parseStacItems,
  parseWfsTypeNames,
} from '../../src/modules/datahub/connectors/catalog-harvest.js';
import { createHarvestService } from '../../src/modules/datahub/harvest.service.js';

describe('catalog harvest parsers', () => {
  it('parses CSW, CKAN, STAC and WFS capabilities metadata', () => {
    expect(parseCswRecords('<csw:Record><dc:title>Vincoli PAI</dc:title><dc:identifier>pai-1</dc:identifier></csw:Record>')).toEqual([
      expect.objectContaining({ title: 'Vincoli PAI', externalId: 'pai-1' }),
    ]);
    expect(parseCkanPackages({
      result: { results: [{ id: 'pkg-1', title: 'DTM', notes: 'desc', tags: [{ name: 'elevation' }], resources: [{ url: 'https://example.test/dtm.zip', format: 'ZIP' }] }] },
    })).toEqual([expect.objectContaining({ externalId: 'pkg-1', downloadUrl: 'https://example.test/dtm.zip' })]);
    expect(parseStacItems({
      features: [{
        id: 'item-1',
        collection: 'sentinel-2',
        properties: { title: 'S2 scene' },
        assets: { visual: { href: 'https://example.test/s2.tif', type: 'image/tiff' } },
        links: [{ rel: 'self', href: 'https://example.test/stac/item-1' }],
      }],
    })).toEqual([expect.objectContaining({ externalId: 'sentinel-2:item-1', format: 'image/tiff' })]);
    expect(parseWfsTypeNames('<wfs:FeatureTypeList><wfs:FeatureType><wfs:Name>reg:boundaries</wfs:Name></wfs:FeatureType></wfs:FeatureTypeList>'))
      .toEqual([expect.objectContaining({ externalId: 'reg:boundaries', format: 'WFS' })]);
  });

  it('upserts synthetic records for local-test harvest endpoints', async () => {
    const repo = {
      findHarvestableEndpoint: vi.fn().mockResolvedValue({
        id: 'ep-1',
        dataSourceId: 'src-1',
        protocol: 'CSW',
        url: 'local-test://rndt',
      }),
      upsertCatalogRecord: vi.fn(),
    };
    const harvest = createHarvestService({ repo });
    await harvest.processHarvest({ endpointId: 'ep-1', query: 'lombardia' });
    expect(repo.upsertCatalogRecord).toHaveBeenCalledWith(expect.objectContaining({
      dataSourceId: 'src-1',
      title: 'rndt harvested layer',
      format: 'CSW',
    }));
  });
});
