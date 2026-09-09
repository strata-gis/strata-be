import type { Database } from '../../core/prisma.js';

// Exact historical endpoints only. Other distributions of these publishers remain active.
const QUARANTINED = [
  { slug: 'regione-lombardia', url: 'https://www.geoportale.regione.lombardia.it/geoserver/ows',
    reason: '2026-09-09: HTTP 404; the official OGC directory advertises dataset-specific WFS endpoints, not this URL.' },
  { slug: 'istat', url: 'https://gisportal.istat.it/server/services',
    reason: '2026-09-09: HTML services landing page, not WFS capabilities. Use verified ISTAT file distributions.' },
  { slug: 'data-europa-eu', url: 'https://data.europa.eu/api/hub/search',
    reason: '2026-09-09: no verified CKAN interface at this endpoint; portal retained as reference.' },
];
export async function applyRegistryOverrides(prisma: Database) {
  for (const entry of QUARANTINED) await prisma.dataSourceEndpoint.updateMany({
    where: { dataSource: { slug: entry.slug }, url: entry.url },
    data: { healthStatus: 'UNAVAILABLE', healthReason: entry.reason },
  });
}
