/**
 * Builds assets/discovery/istat-belfiore-2026.json: ISTAT municipality code → cadastral (Belfiore)
 * code, needed to query the Agenzia delle Entrate cadastre (parcel references start with it).
 *
 *   curl -o /tmp/comuni.csv https://www.istat.it/storage/codici-unita-amministrative/Elenco-comuni-italiani.csv
 *   npx tsx scripts/build-istat-belfiore.ts /tmp/comuni.csv
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const SOURCE_URL = 'https://www.istat.it/storage/codici-unita-amministrative/Elenco-comuni-italiani.csv';
const ISTAT_CODE = 4; // "Codice Comune formato alfanumerico"
const BELFIORE = 19; // "Codice Catastale del comune"

const path = process.argv[2];
if (!path) throw new Error('Usage: tsx scripts/build-istat-belfiore.ts <Elenco-comuni-italiani.csv>');
const raw = readFileSync(path);
const rows = raw.toString('latin1').split(/\r?\n/u).slice(1).filter(Boolean).map((line) => line.split(';'));
const codes: Record<string, string> = {};
for (const row of rows) {
  const code = row[ISTAT_CODE]?.trim();
  const belfiore = row[BELFIORE]?.trim();
  if (code && /^\d{6}$/u.test(code) && belfiore && /^[A-Z]\d{3}$/u.test(belfiore)) codes[code] = belfiore;
}
if (Object.keys(codes).length < 7800) throw new Error(`Only ${Object.keys(codes).length} municipalities parsed: check the CSV layout`);
const asset = {
  version: '2026-01-01',
  sourceUrl: SOURCE_URL,
  sourceSha256: createHash('sha256').update(raw).digest('hex'),
  attribution: 'ISTAT — Elenco dei comuni italiani (CC BY 4.0)',
  codes: Object.fromEntries(Object.entries(codes).sort(([a], [b]) => a.localeCompare(b))),
};
writeFileSync(new URL('../assets/discovery/istat-belfiore-2026.json', import.meta.url), `${JSON.stringify(asset)}\n`);
process.stdout.write(`istat-belfiore: ${Object.keys(codes).length} municipalities\n`);
