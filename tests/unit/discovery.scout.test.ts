import { describe, expect, it } from 'vitest';
import { scoutQuery, selectScoutLayers } from '../../src/modules/discovery/discovery.scout.js';
import type { DiscoveryBrief } from '../../src/modules/discovery/discovery.intent.js';

const brief: DiscoveryBrief = {
  territory: 'Lombardia',
  targetCrs: 'EPSG:25832',
  workflow: 'inquadramento',
  layerTypes: ['boundary'],
  trustedOnly: true,
};

describe('discovery scout', () => {
  it('prefers playbook kinds and extractable WFS or HTTP endpoints', () => {
    const layers = selectScoutLayers(brief, [
      {
        id: 'wms-only',
        name: 'WMS only',
        kind: 'regional_geoportal',
        territory: 'Lombardia',
        license: 'IODL-2.0',
        attribution: 'Regione',
        trustLevel: 'OFFICIAL',
        endpoints: [{ id: 'wms', protocol: 'WMS', url: 'https://example.test/wms' }],
        catalogRecords: [],
      },
      {
        id: 'wfs',
        slug: 'lombardia',
        name: 'Geoportale Lombardia',
        kind: 'regional_geoportal',
        territory: 'Lombardia',
        license: 'IODL-2.0',
        attribution: 'Regione Lombardia',
        trustLevel: 'OFFICIAL',
        endpoints: [{ id: 'wfs-1', protocol: 'WFS', url: 'https://example.test/wfs' }],
        catalogRecords: [{
          id: 'rec-1',
          title: 'Confini comunali',
          externalId: 'boundaries',
          format: 'WFS',
          serviceUri: 'https://example.test/wfs',
          dataSourceEndpointId: 'wfs-1',
        }],
      },
    ]);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({
      title: 'Confini comunali',
      endpointId: 'wfs-1',
      typeName: 'boundaries',
      format: 'geojson',
      trustLevel: 'official',
    });
  });

  it('builds a territory-scoped registry query from the brief', () => {
    expect(scoutQuery(brief)).toEqual({
      query: 'Lombardia',
      territory: 'Lombardia',
      kinds: ['national_statistics', 'regional_geoportal'],
    });
  });
});
