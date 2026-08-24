import { describe, expect, it } from 'vitest';
import { loadRegistryCsv, parseRegistryCsv } from '../../src/modules/datahub/registry.js';

const HEADER = 'slug,name,kind,territory,license,attribution,trustLevel,enabled,protocol,url,version';

describe('Data Hub registry CSV', () => {
  it('parses quoted fields and typed flags', () => {
    const rows = parseRegistryCsv(`${HEADER}\nade,"Agenzia, Entrate",cadastre,Italia,CC-BY,AdE,OFFICIAL,true,WMS,https://example.test/wms,1.3.0`);
    expect(rows).toEqual([expect.objectContaining({
      slug: 'ade',
      name: 'Agenzia, Entrate',
      enabled: true,
      protocol: 'WMS',
      version: '1.3.0',
    })]);
  });

  it('rejects invalid enums and malformed rows', () => {
    expect(() => parseRegistryCsv(`${HEADER}\nx,X,k,IT,l,a,INVALID,true,WFS,https://example.test,2`))
      .toThrow('Invalid trustLevel');
    expect(() => parseRegistryCsv(`${HEADER}\nx,X,k`)).toThrow('expected 11 fields');
  });

  it('registers official AdE regional cadastral zip downloads', async () => {
    const rows = await loadRegistryCsv(new URL('../../docs/datahub/sources-registry.csv', import.meta.url));
    const zips = rows.filter((row) => row.kind === 'cadastre' && row.protocol === 'HTTP');
    expect(zips).toHaveLength(20);
    expect(zips.every((row) => row.trustLevel === 'OFFICIAL' && row.enabled)).toBe(true);
    const lombardia = zips.find((row) => row.slug === 'agenzia-entrate-catasto-lombardia');
    expect(lombardia).toMatchObject({
      territory: 'Lombardia',
      url: 'https://wfs.cartografia.agenziaentrate.gov.it/inspire/wfs/GetDataset.php?dataset=LOMBARDIA.zip',
    });
  });
});
