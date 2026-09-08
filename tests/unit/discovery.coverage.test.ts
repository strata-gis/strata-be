import { describe, expect, it } from 'vitest';
import { registryCandidates, coverageFor, rankCandidate, type CandidateSource } from '../../src/modules/discovery/discovery.candidates.js';
import { profileFor } from '../../src/modules/discovery/discovery.profiles.js';
import type { DiscoveryBrief } from '../../src/modules/discovery/discovery.intent.js';
const titles = ['Confini amministrativi', 'Verde pubblico', 'Censimento arboreo', 'Ortofoto', 'Uso del suolo e impermeabilità',
  'Copertura arborea', 'Immagini ottiche Sentinel-2', 'Immagini termiche', 'Popolazione', 'Catasto'];
function source(): CandidateSource { return { id: 'synthetic', name: 'Test publisher', trustLevel: 'OFFICIAL', license: 'CC-BY-4.0', attribution: 'Test',
  endpoints: [{ id: 'wfs', url: 'https://example.test/wfs', protocol: 'WFS' }], catalogRecords: titles.map((title, index) => ({
    id: String(index), externalId: `test:${index}`, title, keywords: [], bbox: [0, 0, 5, 5], dataSourceEndpointId: 'wfs', harvestedAt: new Date(),
  })) }; }
describe('versioned workflow coverage oracle', () => {
  for (const profileId of ['public_green_trees', 'nbs_urban_climate'] as const) {
    it(`${profileId}: only verified data satisfies each required theme`, () => {
      const profile = profileFor('verde_urbano', profileId)!;
      const brief: DiscoveryBrief = { bbox: [1, 1, 2, 2], targetCrs: 'EPSG:4326', workflow: 'verde_urbano', profile: profileId, trustedOnly: true, layerTypes: [] };
      const candidates = registryCandidates([source()], brief, profile, 1);
      expect(coverageFor(profile, candidates).complete).toBe(false);
      for (const c of candidates) { c.modes = ['service']; c.checks.find((check) => check.id === 'protocol')!.passed = true; }
      expect(coverageFor(profile, candidates)).toMatchObject({ complete: true, missing: [] });
      for (const requirement of profile.required) {
        expect(coverageFor(profile, candidates.filter((c) => !c.requirements.includes(requirement)))).toMatchObject({ complete: false, missing: [requirement] });
      }
      for (const id of ['publisher', 'license', 'coverage', 'protocol', 'freshness']) {
        const copy = structuredClone(candidates);
        for (const c of copy) c.checks.find((check) => check.id === id)!.passed = null;
        expect(coverageFor(profile, copy).complete).toBe(false);
      }
      expect(rankCandidate(candidates[0]!, profile).reasons).toContain('Resolution unavailable');
    });
  }
  it('does not substitute cadastre for public ownership or Landsat optical for thermal data', () => {
    const s = source();
    s.catalogRecords = s.catalogRecords.filter((r) => ['Catasto', 'Immagini ottiche Sentinel-2'].includes(r.title));
    s.catalogRecords[0]!.title = 'Landsat optical imagery';
    const profile = profileFor('verde_urbano', 'nbs_urban_climate')!;
    const candidates = registryCandidates([s], { bbox: [1, 1, 2, 2], layerTypes: [], workflow: 'verde_urbano' } as never, profile, 1);
    expect(candidates.flatMap((c) => c.requirements)).not.toContain('thermal');
    expect(candidates.flatMap((c) => c.requirements)).not.toContain('public_green');
  });
  it('does not classify incidental description mentions as required datasets', () => {
    const s = source();
    s.catalogRecords = [{ ...s.catalogRecords[0]!, title: 'Carta tecnica comunale',
      description: 'The map depicts confini amministrativi, verde pubblico, censimento arboreo and ortofoto.' }];
    expect(registryCandidates([s], { layerTypes: [] } as unknown as DiscoveryBrief,
      profileFor('verde_urbano', 'public_green_trees')!, 1)).toEqual([]);
  });
  it('retains explicit curated file endpoints without inventing geographic coverage', () => {
    const s = source(); s.name = 'Confini amministrativi'; s.catalogRecords = [];
    s.endpoints = [{ id: 'file', protocol: 'HTTP', url: 'https://example.test/boundaries.zip' }];
    const result = registryCandidates([s], { layerTypes: [], bbox: [1, 1, 2, 2] } as unknown as DiscoveryBrief,
      profileFor('verde_urbano', 'public_green_trees')!, 1);
    expect(result).toHaveLength(1);
    expect(result[0]?.checks.find((c) => c.id === 'coverage')?.passed).toBeNull();
  });
});
