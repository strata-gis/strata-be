// Read-only public metadata smoke. No application account, acquisition, LLM or paid search provider.
import { readFile, writeFile } from 'node:fs/promises';
import { createHarvestService } from '../src/modules/datahub/harvest.service.ts';
import { parseStacItems } from '../src/modules/datahub/connectors/catalog-harvest.ts';
import { publicMetadata } from '../src/core/public-http.ts';
import { registryCandidates, coverageFor, rankCandidate, compareCandidates } from '../src/modules/discovery/discovery.candidates.ts';
import { createCandidateVerifier } from '../src/modules/discovery/discovery.verify.ts';
import { discoverySearchTerms } from '../src/modules/discovery/discovery.search-terms.ts';
import { profileFor } from '../src/modules/discovery/discovery.profiles.ts';
import { resolveAoi } from '../src/modules/discovery/discovery.aoi.ts';
const output = process.argv[2];
if (!output) throw new Error('Usage: node --import tsx scripts/discovery-public-smoke.mjs /absolute/path/report.json');
const started = Date.now();
const aoi = resolveAoi('', { administrativeCode: '015146' });
const sources = [];
const harvests = [];
const city = { id: 'milano', name: 'Comune di Milano Open Data', trustLevel: 'OFFICIAL', license: '', attribution: 'Comune di Milano',
  endpoints: [{ id: 'milano-ckan', protocol: 'CKAN', url: 'https://dati.comune.milano.it/api/3' }], catalogRecords: [] };
try {
  const result = await createHarvestService({ repo: {
    async findHarvestableEndpoint() { return { ...city.endpoints[0], dataSourceId: city.id }; },
    async upsertCatalogRecord(record) { city.catalogRecords.push({ ...record, id: record.externalId, harvestedAt: new Date() }); },
  } }).processHarvest({ endpointId: city.endpoints[0].id, datasetQuery: 'title:(' + [...new Set(['public_green_trees', 'nbs_urban_climate'].flatMap((id) => discoverySearchTerms(profileFor('verde_urbano', id))))].map((t) => `"${t}"`).join(' OR ') + ')' });
  harvests.push({ source: city.id, ...result }); sources.push(city);
} catch (error) { harvests.push({ source: city.id, error: String(error) }); }
const stac = 'https://stac.dataspace.copernicus.eu/v1/search';
try {
  const url = new URL(stac); url.searchParams.set('bbox', aoi.bbox.join(',')); url.searchParams.set('limit', '2');
  url.searchParams.set('collections', 'sentinel-2-l2a'); url.searchParams.set('sortby', '-datetime');
  const response = await publicMetadata(url.href); if (response.status !== 200) throw new Error(`STAC HTTP ${response.status}`);
  const records = parseStacItems(JSON.parse(response.text));
  sources.push({ id: 'copernicus', name: 'Copernicus Data Space', trustLevel: 'OFFICIAL', license: 'Copernicus data licence', attribution: 'European Union Copernicus programme',
    endpoints: [{ id: 'stac', protocol: 'STAC', url: stac }], catalogRecords: records.map((r) => ({ ...r, id: r.externalId, metadata: r, dataSourceEndpointId: 'stac', harvestedAt: new Date() })) });
  harvests.push({ source: 'copernicus', scope: 'two latest Sentinel-2 scenes intersecting AOI; not an exhaustive harvest', records: records.length });
} catch (error) { harvests.push({ source: 'copernicus', error: String(error) }); }
const index = JSON.parse(await readFile(new URL('../assets/discovery/istat-2026.json', import.meta.url), 'utf8'));
const bbox = index.places.reduce((b, p) => [Math.min(b[0], p.bbox[0]), Math.min(b[1], p.bbox[1]), Math.max(b[2], p.bbox[2]), Math.max(b[3], p.bbox[3])], [180,90,-180,-90]);
sources.push({ id: 'istat', name: 'ISTAT', trustLevel: 'OFFICIAL', license: 'CC-BY-4.0', attribution: index.attribution,
  endpoints: [{ id: 'istat-file', protocol: 'HTTP', url: index.sourceUrl }], catalogRecords: [{ id: 'istat', externalId: 'confini-2026',
    title: 'Confini amministrativi 2026', keywords: ['boundary'], bbox, dataSourceEndpointId: 'istat-file', harvestedAt: new Date(),
    metadata: { updatedAt: index.version, distributions: [{ id: '2026', protocol: 'HTTP', format: 'zip', url: index.sourceUrl }] } }] });
const profiles = [];
for (const id of ['public_green_trees', 'nbs_urban_climate']) {
  const profile = profileFor('verde_urbano', id);
  const brief = { workflow: 'verde_urbano', profile: id, bbox: aoi.bbox, layerTypes: [], trustedOnly: true };
  const candidates = registryCandidates(sources, brief, profile, 1).map((c) => rankCandidate(c, profile)).sort(compareCandidates);
  const balanced = new Map();
  for (const r of profile.required) for (const c of candidates.filter((c) => c.requirements.includes(r)).slice(0, 4)) balanced.set(c.key, c);
  const verify = createCandidateVerifier(); const checked = [];
  for (const c of balanced.values()) checked.push(await verify(c));
  profiles.push({ id, catalogCandidates: candidates.length, checkedCandidates: checked.length, coverage: coverageFor(profile, checked),
    candidates: checked.map(({ title, sourceName, distribution, requirements, modes, checks, estimatedBytes }) => ({ title, sourceName, distribution, requirements, modes, checks, estimatedBytes })) });
}
const report = { kind: 'live-public-local', staging: false, synthetic: false, acquiredFiles: 0, paidProviderCalls: 0, creditsCharged: 0,
  recordedAt: new Date().toISOString(), elapsedMs: Date.now() - started, aoi, harvests, profiles };
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output, elapsedMs: report.elapsedMs, harvests, profiles: profiles.map(({ id, coverage, checkedCandidates }) => ({ id, coverage, checkedCandidates })) }));
