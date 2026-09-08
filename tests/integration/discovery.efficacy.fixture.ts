import type { Database } from '../../src/core/prisma.js';

// Independently declared from the approved product requirements, not from profileFor().
export const expectedProfiles = {
  public_green_trees: ['boundary', 'public_green', 'trees', 'ortho'],
  nbs_urban_climate: ['boundary', 'land_cover', 'canopy', 'optical', 'thermal', 'population'],
} as const;
export const fixtures = [
  ['01', 'boundary', 'Administrative boundaries', 'WFS'],
  ['02', 'public_green', 'Public green parks', 'WFS'],
  ['03', 'trees', 'Tree inventory', 'WFS'],
  ['04', 'ortho', 'Orthophoto mosaic', 'WMS'],
  ['05', 'land_cover', 'Land cover polygons', 'WFS'],
  ['06', 'canopy', 'Tree cover raster', 'WMS'],
  ['07', 'optical', 'Multispectral optical imagery', 'WMS'],
  ['08', 'thermal', 'Surface temperature thermal imagery', 'WMS'],
  ['09', 'population', 'Population grid', 'WFS'],
  ['10', 'cadastre', 'Cadastral parcels', 'WFS'],
] as const;
export async function seedEfficacyCatalog(prisma: Database) {
  await prisma.dataSource.deleteMany();
  const source = await prisma.dataSource.create({ data: { slug: '__test_efficacy', name: 'Synthetic public authority',
    kind: 'national', territory: 'Italia', license: 'CC-BY-4.0', attribution: 'Synthetic fixture', trustLevel: 'OFFICIAL',
    endpoints: { create: ['WFS', 'WMS'].map(protocol => ({ protocol: protocol as 'WFS' | 'WMS', url: `local-test://efficacy-${protocol.toLowerCase()}` })) },
  }, include: { endpoints: true } });
  for (const endpoint of source.endpoints) await prisma.catalogHarvest.create({ data: { endpointId: endpoint.id,
    status: 'SUCCEEDED', recordCount: 10, expiresAt: new Date(Date.now() + 60_000) } });
  for (const [id, , title, protocol] of fixtures) {
    const endpoint = source.endpoints.find(e => e.protocol === protocol)!;
    await prisma.catalogRecord.create({ data: { dataSourceId: source.id, dataSourceEndpointId: endpoint.id,
      externalId: `fixture-${id}`, title, keywords: [], bbox: [0, 0, 3, 3],
      metadata: { distributions: [{ id: `layer-${id}`, url: endpoint.url, typeName: `fixture-${id}`, protocol,
        format: protocol === 'WFS' ? 'geojson' : 'image/png', nativeCrs: 'EPSG:4326' }] },
    } });
  }
  for (const [index, title] of ['Referendum popolazione', 'Impianti termici', 'Nascite della popolazione'].entries()) {
    const endpoint = source.endpoints[0]!;
    await prisma.catalogRecord.create({ data: { dataSourceId: source.id, dataSourceEndpointId: endpoint.id,
      externalId: `decoy-${index}`, title, keywords: [], bbox: [0, 0, 3, 3],
      metadata: { distributions: [{ id: `decoy-${index}`, url: endpoint.url, typeName: `decoy-${index}`, protocol: 'WFS' }] },
    } });
  }
}
