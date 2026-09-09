import { readFile } from 'node:fs/promises';
import type { Database } from '../src/core/prisma.js';
import { createDataHubRepository } from '../src/modules/datahub/datahub.repository.js';
import type { PlaceIndex } from '../src/modules/discovery/discovery.aoi.js';

// A curated distribution backed by the same reproducible ISTAT source used for AOI resolution.
export async function seedDiscovery(prisma: Database) {
  const index = JSON.parse(await readFile(new URL('../assets/discovery/istat-2026.json', import.meta.url), 'utf8')) as PlaceIndex;
  const source = await prisma.dataSource.findUnique({ where: { slug: 'istat-confini-2026' }, include: { endpoints: true } });
  const endpoint = source?.endpoints.find((e) => e.url === index.sourceUrl);
  if (!source || !endpoint) return;
  const bbox = index.places.reduce((extent, place) => [Math.min(extent[0]!, place.bbox[0]), Math.min(extent[1]!, place.bbox[1]),
    Math.max(extent[2]!, place.bbox[2]), Math.max(extent[3]!, place.bbox[3])], [180, 90, -180, -90]);
  await createDataHubRepository(prisma).upsertCatalogRecord({ dataSourceId: source.id, dataSourceEndpointId: endpoint.id,
    externalId: 'istat:confini-generalizzati:2026', title: 'ISTAT — Confini amministrativi generalizzati al 1 gennaio 2026',
    keywords: ['confini', 'boundary'], bbox, format: 'zip', downloadUrl: index.sourceUrl,
    metadata: { license: 'CC-BY-4.0', bbox, updatedAt: index.version, sourceSha256: index.sourceSha256,
      coverageEvidence: 'Envelope of every municipality in the versioned ISTAT boundary archive',
      licenseEvidence: 'https://www.istat.it/note-legali/',
      distributions: [{ id: 'generalizzati-2026', url: index.sourceUrl, protocol: 'HTTP', format: 'zip', nativeCrs: 'EPSG:32632' }] },
  });
}
