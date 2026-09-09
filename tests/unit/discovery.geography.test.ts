import { describe, expect, it } from 'vitest';
import { metadataEnvelope, ckanGeography, observationPeriod } from '../../src/modules/datahub/connectors/catalog-geography.js';
import { assessGeography } from '../../src/modules/discovery/discovery.geography.js';
import type { DiscoveryBrief } from '../../src/modules/discovery/discovery.intent.js';
import type { PlaceIndex } from '../../src/modules/discovery/discovery.aoi.js';
import { shortlist } from '../../src/modules/discovery/discovery.shortlist.js';
import { profileFor } from '../../src/modules/discovery/discovery.profiles.js';
import { rankCandidate, type DiscoveryCandidate } from '../../src/modules/discovery/discovery.candidates.js';
import { conflictingTerritorialHint } from '../../src/modules/discovery/discovery.territory-hints.js';
import { eligibleRequirements } from '../../src/modules/discovery/discovery.assessment.js';
import { matchThemes } from '../../src/modules/discovery/discovery.themes.js';

const places: PlaceIndex = { version: 'synthetic', sourceUrl: 'https://example.test/admin', sourceSha256: 'synthetic', places: [
  { code: '000001', name: 'First Town', aliases: [], provinceCode: '000', province: 'First Province', regionCode: '00', region: 'First Region', bbox: [0, 0, 3, 3] },
  { code: '000002', name: 'Second Town', aliases: [], provinceCode: '001', province: 'Second Province', regionCode: '01', region: 'Second Region', bbox: [10, 10, 13, 13] },
] };
const brief = { bbox: [1, 1, 2, 2], aoi: { code: '000001' } } as DiscoveryBrief;
it('does not substitute park or parcel boundaries for administrative boundaries', () => {
  expect(matchThemes('Public parks boundaries', ['boundary', 'public_green'])).toEqual(['public_green']);
  expect(matchThemes('Confini del Parco Regionale', ['boundary'])).toEqual([]);
  expect(matchThemes('Cadastral parcel boundaries', ['boundary', 'cadastre'])).toEqual(['cadastre']);
  expect(matchThemes('Census boundaries', ['boundary'])).toEqual([]);
  expect(matchThemes('Municipal boundaries near protected parks', ['boundary'])).toEqual(['boundary']);
});
it('does not mistake census-area geometry with a broad population tag for demographic observations', () => {
  expect(matchThemes('Localizzazione sezioni di Censimento 2011 popolazione', ['population'], 'Localizzazione sezioni di Censimento 2011')).toEqual([]);
  expect(matchThemes('Aree di Censimento popolazione', ['population'], 'Aree di Censimento')).toEqual([]);
  expect(matchThemes('Census boundaries population', ['population'], 'Census boundaries')).toEqual([]);
  expect(matchThemes('Popolazione residente per sezioni di censimento', ['population'])).toEqual(['population']);
});
describe('dataset geography rather than aggregator geography', () => {
  it('extracts Polygon and Feature envelopes', () => {
    const geometry = { type: 'Polygon', coordinates: [[[0, 0], [3, 0], [3, 3], [0, 3], [0, 0]]] };
    expect(metadataEnvelope(JSON.stringify(geometry))).toEqual([0, 0, 3, 3]);
    expect(metadataEnvelope({ type: 'Feature', geometry })).toEqual([0, 0, 3, 3]);
    expect(ckanGeography({ extras: [{ key: 'spatial', value: JSON.stringify(geometry) }] }).bbox).toEqual([0, 0, 3, 3]);
  });
  it('does not transfer publisher territory or a title hint into coverage', () => {
    expect(assessGeography({ publisher: { name: 'National authority' }, title: 'First Town trees' }, undefined, brief, true, places).spatialStatus).toBe('unknown');
  });
  it('uses explicit administrative scope even when point extent is smaller', () => {
    expect(assessGeography({ administrativeReferences: ['000001'] }, [1.2, 1.2, 1.8, 1.8], brief, true, places).spatialStatus).toBe('covered');
    expect(assessGeography({ administrativeReferences: ['000001'] }, undefined, brief, false, places).spatialStatus).toBe('unknown');
  });
  it('excludes another declared municipality and does not ignore conflicting geometry', () => {
    expect(assessGeography({ administrativeReferences: ['Second Town'] }, undefined, brief, true, places).spatialStatus).toBe('incompatible');
    expect(assessGeography({ administrativeReferences: ['000001'] }, [10, 10, 13, 13], brief, true, places).spatialStatus).toBe('incompatible');
  });
  it('retains ambiguous names as unknown', () => {
    const ambiguous = { ...places, places: places.places.map((p) => ({ ...p, name: 'Same Town' })) };
    expect(assessGeography({ administrativeReferences: ['Same Town'] }, undefined, brief, true, ambiguous).spatialStatus).toBe('unknown');
  });
  it('flags conflicting municipal publishers for review without using them to prove coverage', () => {
    expect(conflictingTerritorialHint({ publisher: { name: 'Comune di Second Town - Environment' } }, 'Trees', brief, places)).toContain('Second Town');
    expect(conflictingTerritorialHint({ publisher: { name: 'National publisher' } }, 'Comune di Second Town — boundary', brief, places)).toContain('Second Town');
    expect(conflictingTerritorialHint({ publisher: { name: 'Comune di First Town' } }, 'Trees', brief, places)).toBeUndefined();
    expect(assessGeography({ publisher: { name: 'Comune di First Town' } }, undefined, brief, true, places).spatialStatus).toBe('unknown');
  });
  it('recognizes bare municipal publishers and named geographic references only as review hints', () => {
    expect(conflictingTerritorialHint({ publisher: { name: 'Second Town' } }, 'Land cover', brief, places)).toBe('Second Town');
    const other = 'https://www.geonames.org/999999/second-town.html';
    expect(conflictingTerritorialHint({ administrativeReferences: [other] }, 'Thermal image', brief, places)).toBe(other);
    const own = { publisher: { name: 'First Town' }, administrativeReferences: ['https://www.geonames.org/888888/first-town.html'] };
    expect(conflictingTerritorialHint(own, 'Trees', brief, places)).toBeUndefined();
    expect(assessGeography(own, undefined, brief, true, places).spatialStatus).toBe('unknown');
    expect(conflictingTerritorialHint({ administrativeReferences: ['https://unrelated.test/999999/second-town.html'] }, 'Trees', brief, places)).toBeUndefined();
  });
  it('keeps observation dates separate from metadata modification', () => {
    expect(observationPeriod('[{"temporal_start":"2015-01-01","temporal_end":"2016-01-01"}]')).toEqual({ start: '2015-01-01', end: '2016-01-01' });
    expect(observationPeriod('[{"metadata_modified":"2026-09-09"}]')).toBeUndefined();
  });
});
it('reserves places for distinct datasets and deduplicates distribution URLs', () => {
  const candidates = Array.from({ length: 100 }, (_, i) => ({ key: String(i), datasetId: i < 70 ? 'same' : `dataset-${i}`,
    requirements: [i === 99 ? 'trees' : 'boundary'], rank: 100 - i, distribution: { id: String(i), protocol: 'HTTP', url: `https://example.test/${i}` },
    spatialStatus: 'covered' })) as DiscoveryCandidate[];
  candidates.push({ ...candidates[0]!, key: 'duplicate' });
  const result = shortlist(candidates, profileFor('verde_urbano', 'public_green_trees')!);
  expect(result).toHaveLength(48);
  expect(result.some((c) => c.key === '99')).toBe(true);
  expect(new Set(result.map((c) => c.datasetId)).size).toBe(31);
  expect(new Set(result.map((c) => c.distribution.url)).size).toBe(result.length);
});
it('ranks an AOI-relevant requirement above a readable complementary file with unknown territory', () => {
  const base = { checks: ['publisher', 'license', 'freshness', 'protocol'].map((id) => ({ id, passed: true })),
    modes: ['file'], distribution: { protocol: 'HTTP', url: 'https://example.test/trees.zip', format: 'SHP' },
    maxCredits: 16, trustLevel: 'OFFICIAL' } as DiscoveryCandidate;
  const required = { ...base, requirements: ['trees'], spatialStatus: 'covered',
    checks: [...base.checks, { id: 'coverage', passed: true }], content: { kind: 'unknown', status: 'unverified' } } as DiscoveryCandidate;
  const complementary = { ...base, requirements: ['roads'], spatialStatus: 'unknown',
    checks: [...base.checks, { id: 'coverage', passed: null }], content: { kind: 'vector', status: 'identified' } } as DiscoveryCandidate;
  const profile = profileFor('verde_urbano', 'public_green_trees')!;
  expect(rankCandidate(required, profile).rank).toBeGreaterThan(rankCandidate(complementary, profile).rank);
  const verified = { ...required, content: { ...required.content!, kind: 'vector', status: 'identified' } } as DiscoveryCandidate;
  expect(rankCandidate(verified, profile).rank).toBeGreaterThan(required.rank);
  expect(eligibleRequirements({ ...verified, content: { ...verified.content!, kind: 'mixed', hasUnlinkedTables: true } }, 'file')).toEqual([]);
});
for (const alternative of ['table', 'unavailable', 'uncertain'] as const) {
  it(`keeps identified GIS in the preview instead of a cheaper ${alternative} distribution of the same dataset`, () => {
    const base = { datasetId: 'one-dataset', checks: ['publisher', 'license', 'freshness', 'protocol'].map(id => ({ id, passed: true })),
      spatialStatus: 'unknown', requirements: ['trees'], trustLevel: 'OFFICIAL', verificationPolicy: 'discovery-verification/2' } as DiscoveryCandidate;
    const gis = { ...base, key: 'gis', modes: ['file'], maxCredits: 16,
      distribution: { id: 'gis', protocol: 'HTTP', format: 'ZIP', url: 'https://example.test/geometry.zip' },
      content: { kind: 'vector', status: 'identified' } } as DiscoveryCandidate;
    const cheaper = { ...base, key: 'cheaper', modes: alternative === 'uncertain' ? ['file'] : ['reference'], maxCredits: 0,
      distribution: { id: 'cheaper', protocol: 'HTTP', format: 'ZIP', url: 'https://example.test/alternative.zip' },
      content: { kind: alternative === 'table' ? 'table' : 'unknown', status: alternative === 'table' ? 'identified' : 'unverified' } } as DiscoveryCandidate;
    const profile = profileFor('verde_urbano', 'public_green_trees')!;
    const result = shortlist([cheaper, gis].map(c => rankCandidate(c, profile)), profile, 1);
    expect(result.map(c => c.key)).toEqual(['gis']);
    expect(eligibleRequirements(gis, 'file')).toEqual([]);
  });
}
