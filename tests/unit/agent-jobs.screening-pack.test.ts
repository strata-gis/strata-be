import { describe, expect, it } from 'vitest';
import { classify, loadScreeningPack } from '../../src/modules/agent-jobs/agents/screening-vincoli/pack.js';

const pack = loadScreeningPack(new URL('../../assets/agent-packs/screening-vincoli/lombardia.json', import.meta.url));
const theme = (id: string) => pack.themes.find((item) => item.id === id)!;

describe('Lombardy screening pack', () => {
  it('validates, declares commercial-use licences and only uses the three severities', () => {
    expect(pack.themes.map((item) => item.id)).toEqual(['pgra_alluvioni', 'pai_fasce', 'pai_dissesti', 'natura2000', 'aree_protette',
      'vincoli_paesaggistici', 'boschi', 'fattibilita_geologica', 'classificazione_sismica', 'vincolo_idrogeologico', 'rete_ecologica_regionale']);
    for (const item of pack.themes) {
      expect(item.licence).toMatchObject({ id: 'CC-BY-4.0', commercial: 'yes' });
      expect(Object.values(item.classes).every((def) => ['alta', 'attenzione', 'info'].includes(def.severity))).toBe(true);
    }
  });

  it('carries the expert review of 21/10/2026 with its severities', () => {
    expect(pack.version).toBe(2);
    expect(pack).toMatchObject({ sourceLevel: 'regionale' });
    expect(pack.disclaimer).toContain('livello regionale');
    expect(pack.reviews?.[0]).toMatchObject({ date: '2026-10-21', reviewer: expect.stringContaining('agronomo') });
    const severity = (themeId: string, key: string) => theme(themeId).classes[key]?.severity;
    for (const key of ['122', '212', '215']) expect(severity('pai_dissesti', key)).toBe('alta');
    for (const key of ['213', '216']) expect(severity('pai_dissesti', key)).toBe('attenzione');
    for (const key of ['6', '7', '12']) expect(severity('vincoli_paesaggistici', key)).toBe('alta');
    for (const key of ['311*', '312*', '313*', '314*']) expect(severity('boschi', key)).toBe('alta');
    expect(theme('boschi').limitations.join(' ')).toContain('PIF');
  });

  it('classifies by field, by fixed layer class and by prefix', () => {
    expect(classify(theme('pgra_alluvioni'), 'geonode:itn008_p3_rp_vigente', { scen: 'H' })?.def).toMatchObject({ code: 'P3', severity: 'alta' });
    expect(classify(theme('pai_fasce'), 'geonode:paipo_fasciab_dis_fiume_vigente', {})?.def).toMatchObject({ code: 'FASCIA_B', severity: 'alta' });
    expect(classify(theme('pai_dissesti'), '4', { LEGENDAPAI: 221 })?.def.code).toBe('RME_Z1');
    expect(classify(theme('pai_dissesti'), '3', { LEGENDA_PAI: 112 })?.def.code).toBe('Fq');
    expect(classify(theme('boschi'), '1', { DESCRIZIONE: '3113 Boschi di latifoglie a densità media e alta' })?.def.code).toBe('BOSCO_LATIFOGLIE');
    expect(classify(theme('boschi'), '1', { DESCRIZIONE: '3241 Cespuglieti' })?.def.code).toBe('CESPUGLIETO_ARBOREO');
    expect(classify(theme('classificazione_sismica'), '0', { ZONA: 9 })).toBeNull();
    expect(classify(theme('vincolo_idrogeologico'), '0', {})?.def).toMatchObject({ code: 'VINCOLO_IDRO', severity: 'attenzione' });
    expect(classify(theme('rete_ecologica_regionale'), '2', {})?.def).toMatchObject({ code: 'RER_PRIMO_LIVELLO', severity: 'attenzione' });
    expect(classify(theme('rete_ecologica_regionale'), '3', {})?.def.severity).toBe('info');
  });
});
