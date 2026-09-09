// Build-time only: Node + GDAL. Runtime resolution uses the checked-in public index.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const archive = resolve(process.argv[2] ?? 'Limiti01012026_g.zip');
const output = resolve(process.argv[3] ?? 'assets/discovery/istat-2026.json');
const version = '2026-01-01';
const sourceUrl = 'https://www.istat.it/storage/cartografia/confini_amministrativi/generalizzati/2026/Limiti01012026_g.zip';
const sourceSha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
if (sourceSha256 !== 'b011a590656c3a3ebc297fba80726a376aa843b6f164641cf6a4a990021a81d6') {
  throw new Error('ISTAT archive changed: review the new release and update the pinned version/hash explicitly');
}
const temp = await mkdtemp(join(tmpdir(), 'strata-istat-'));
async function features(prefix) {
  const layer = `${prefix}01012026_g`;
  const target = join(temp, `${prefix}.json`);
  execFileSync('ogr2ogr', ['-f', 'GeoJSON', '-t_srs', 'EPSG:4326', '-lco', 'WRITE_BBOX=YES',
    '-oo', 'ENCODING=UTF-8', target, `/vsizip/${archive}/${layer}/${layer}_WGS84.shp`]);
  return JSON.parse(await readFile(target, 'utf8')).features;
}
try {
  const regions = await features('Reg');
  const provinces = await features('ProvCM');
  const communes = await features('Com');
  const places = communes.map(({ properties: p, bbox }) => {
    const region = regions.find((f) => f.properties.COD_REG === p.COD_REG);
    const province = provinces.find((f) => f.properties.COD_UTS === p.COD_UTS);
    if (!region || !province || bbox.length !== 4) throw new Error(`Incomplete hierarchy: ${p.PRO_COM_T}`);
    return { code: String(p.PRO_COM_T).padStart(6, '0'), name: p.COMUNE,
      aliases: p.COMUNE_A && p.COMUNE_A !== p.COMUNE ? [p.COMUNE_A] : [],
      provinceCode: String(p.COD_UTS).padStart(3, '0'), province: province.properties.DEN_UTS,
      regionCode: String(p.COD_REG).padStart(2, '0'), region: region.properties.DEN_REG,
      // Round outward, never shrink the transformed geometry's envelope.
      bbox: bbox.map((v, i) => (i < 2 ? Math.floor(v * 1e7) : Math.ceil(v * 1e7)) / 1e7) };
  }).sort((a, b) => a.code.localeCompare(b.code));
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, JSON.stringify({ version, sourceUrl, sourceSha256,
    sourceCrs: 'EPSG:32632', crs: 'EPSG:4326', attribution: 'ISTAT — confini amministrativi a fini statistici',
    scope: 'Statistical boundaries; bounding boxes are envelopes, not administrative polygons.', places }));
  console.log(`Wrote ${places.length} municipalities to ${output}; source SHA256 ${sourceSha256}`);
} finally { await rm(temp, { recursive: true, force: true }); }
