import { describe, expect, it } from 'vitest';
import { classify, loadScreeningPack } from '../../src/modules/agent-jobs/agents/screening-vincoli/pack.js';

const pack = loadScreeningPack(new URL('../../datasets/agent-packs/screening-vincoli/lombardia.json', import.meta.url));
const theme = (id: string) => pack.themes.find((item) => item.id === id)!;

describe('Lombardy screening pack', () => {
  it('validates, declares commercial-use licences and only uses the three severities', () => {
    expect(pack.themes.map((item) => item.id)).toEqual(['pgra_alluvioni', 'pai_fasce', 'pai_dissesti', 'natura2000', 'aree_protette',
      'vincoli_paesaggistici', 'boschi', 'fattibilita_geologica', 'classificazione_sismica']);
    for (const item of pack.themes) {
      expect(item.licence).toMatchObject({ id: 'CC-BY-4.0', commercial: 'yes' });
      expect(Object.values(item.classes).every((def) => ['alta', 'attenzione', 'info'].includes(def.severity))).toBe(true);
    }
  });

  it('classifies by field, by fixed layer class and by prefix', () => {
    expect(classify(theme('pgra_alluvioni'), 'geonode:itn008_p3_rp_vigente', { scen: 'H' })?.def).toMatchObject({ code: 'P3', severity: 'alta' });
    expect(classify(theme('pai_fasce'), 'geonode:paipo_fasciab_dis_fiume_vigente', {})?.def).toMatchObject({ code: 'FASCIA_B', severity: 'alta' });
    expect(classify(theme('pai_dissesti'), '4', { LEGENDAPAI: 221 })?.def.code).toBe('RME_Z1');
    expect(classify(theme('pai_dissesti'), '3', { LEGENDA_PAI: 112 })?.def.code).toBe('Fq');
    expect(classify(theme('boschi'), '1', { DESCRIZIONE: '3113 Boschi di latifoglie a densità media e alta' })?.def.code).toBe('BOSCO_LATIFOGLIE');
    expect(classify(theme('boschi'), '1', { DESCRIZIONE: '3241 Cespuglieti' })?.def.code).toBe('CESPUGLIETO_ARBOREO');
    expect(classify(theme('classificazione_sismica'), '0', { ZONA: 9 })).toBeNull();
  });
});
