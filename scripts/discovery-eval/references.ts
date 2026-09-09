import { createHash } from 'node:crypto';
import { publicMetadata } from '../../src/core/public-http.js';
import { array, object, string } from '../../src/modules/datahub/connectors/catalog.types.js';

// Declared independently before the run; none of these records are injected into the registry.
const references = [
  { city: 'Milano', id: '609a5892-f5fa-4fa3-98e3-eab9ebeba5b8', profile: 'public_green_trees', kind: 'CKAN', base: 'https://dati.comune.milano.it/api/3' },
  { city: 'Milano', id: '588ecbc0-6edc-4814-888e-8790fdba1e35', profile: 'nbs_urban_climate', kind: 'CKAN', base: 'https://dati.comune.milano.it/api/3' },
  { city: 'Milano', id: 'e75d91fa-eca6-4ee5-b96e-08bcdbb8d6f0', profile: '*', kind: 'CKAN', base: 'https://dati.comune.milano.it/api/3' },
  { city: 'Torino', id: 'alberate', profile: 'public_green_trees', kind: 'CKAN', base: 'https://aperto.comune.torino.it/api/3' },
  { city: 'Bologna', id: 'alberi-manutenzioni', profile: 'public_green_trees', kind: 'ODS', base: 'https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets' },
];
export async function verifyEvaluationReferences(cities: string[]) {
  const verified = [];
  for (const ref of references.filter((r) => cities.includes(r.city))) {
    const url = ref.kind === 'CKAN' ? `${ref.base}/action/package_show?id=${ref.id}` : `${ref.base}/${ref.id}`;
    try {
      const response = await publicMetadata(url);
      if (response.status !== 200) throw new Error(`Reference metadata HTTP ${response.status}`);
      const payload = object(JSON.parse(response.text)); const record = object(payload.result ?? payload);
      if (ref.kind === 'CKAN' && (!record.id || payload.success !== true)) throw new Error('Invalid reference metadata');
      const resourceUrls = ref.kind === 'CKAN' ? array(record.resources).map((r) => string(object(r).url)).filter((s): s is string => Boolean(s))
        : [`${ref.base}/${ref.id}/exports/geojson`];
      verified.push({ ...ref, metadataUrl: url, verifiedAt: new Date().toISOString(), metadataAvailable: true,
        title: string(record.title ?? object(object(record.metas).default).title), resourceUrls,
        evidenceSha256: createHash('sha256').update(response.text).digest('hex') });
    } catch (error) { verified.push({ ...ref, metadataUrl: url, verifiedAt: new Date().toISOString(), metadataAvailable: false, error: String(error), resourceUrls: [] }); }
  }
  return verified;
}
export type EvaluationReferences = Awaited<ReturnType<typeof verifyEvaluationReferences>>;
export function referenceRecall(refs: EvaluationReferences, scenario: { city: string; profile: string }, candidates: unknown[]) {
  const canonical = (value: string) => { try { const u = new URL(value); u.protocol = 'https:'; u.hash = ''; u.searchParams.sort();
    u.pathname = u.pathname.replace(/\/api\/(?:explore\/)?v2(?:\.1)?\/catalog\//u, '/api/catalog/'); return u.href; } catch { return value; } };
  const available = refs.filter((r) => r.city === scenario.city && (r.profile === '*' || r.profile === scenario.profile) && r.metadataAvailable);
  const matches = (ref: EvaluationReferences[number]) => candidates.map(object)
    .filter(c => ref.resourceUrls.some(url => canonical(String(object(c.distribution).url)) === canonical(url)));
  const acquirable = (candidate: Record<string, unknown>) => array(candidate.modes).some(mode => mode === 'file' || mode === 'service');
  const recalled = available.filter(r => matches(r).length > 0);
  return { referenceMetadataAvailable: available.length, recalledDatasets: recalled.length,
    recalledAcquirableDatasets: recalled.filter(r => matches(r).some(acquirable)).length,
    recalledIdentifiedGisDatasets: recalled.filter(r => matches(r).some(c => acquirable(c)
      && object(c.content).status === 'identified' && ['vector', 'raster', 'mixed', 'service'].includes(String(object(c.content).kind)))).length,
    recalledCoveredDatasets: recalled.filter(r => matches(r).some(c => acquirable(c)
      && Object.values(object(c.eligibleRequirementsByMode)).some(requirements => array(requirements).length > 0))).length,
    missingDatasetIds: available.filter((r) => !recalled.includes(r)).map((r) => r.id),
    unavailableReferenceIds: refs.filter((r) => r.city === scenario.city && !r.metadataAvailable).map((r) => r.id) };
}
