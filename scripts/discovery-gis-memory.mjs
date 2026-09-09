// Synthetic GIS volume gate. Always set TMPDIR to the SSD/disc-backed worker scratch volume.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';
import { mkdtemp, stat, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { inspectGisFiles } from '../src/modules/discovery/discovery.gdal.ts';
import { verifyObservedExtents } from '../src/modules/discovery/discovery.observed-extent.ts';
import { writeCheckedKit, expandCheckedZip } from '../src/modules/discovery/discovery.zip.ts';
const exec = promisify(execFile);
const edge = Number(process.env.DISCOVERY_GIS_RASTER_EDGE ?? 8192);
assert(Number.isInteger(edge) && edge >= 256 && edge <= 32744);
const root = await mkdtemp(join(tmpdir(), 'strata-gis-memory-'));
const env = { ...process.env, GDAL_CACHEMAX: '32', GDAL_PAM_ENABLED: 'NO' };
try {
  const path = join(root, 'synthetic.tif');
  await exec('gdal_create', ['-of', 'GTiff', '-outsize', String(edge), String(edge), '-bands', '2', '-ot', 'Byte',
    '-burn', '1', '-a_srs', 'EPSG:4326', '-a_ullr', '0', '2', '2', '0', '-co', 'COMPRESS=NONE', path], { env, timeout: 300_000 });
  const sizeBytes = (await stat(path)).size;
  assert(sizeBytes <= 2_147_483_648 - 2_097_152, 'Leave the same packaging allowance as selected acquisitions');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const source = { path, name: 'synthetic.tif', sizeBytes, sha256: hash.digest('hex') };
  const inspected = await inspectGisFiles([source]);
  await verifyObservedExtents(inspected, [1, 1, 2, 2]);
  const kit = await writeCheckedKit(join(root, 'kit.zip'), [{ ...source, name: 'layers/synthetic.tif' }], {
    schemaVersion: 'strata-discovery/1', synthetic: true, layers: inspected,
    files: [{ path: 'layers/synthetic.tif', sizeBytes, sha256: source.sha256 }],
  });
  const expanded = await expandCheckedZip(join(root, 'kit.zip'), join(root, 'expanded'));
  const raster = expanded.find((f) => f.name === 'layers/synthetic.tif');
  assert.equal(raster?.sha256, source.sha256);
  const checked = await inspectGisFiles([raster]);
  assert.equal(checked[0].nativeCrs, 'EPSG:4326');
  // Read every raster block, rather than checking only the container header and metadata.
  const { stdout } = await exec('gdalinfo', ['-json', '-checksum', raster.path], { env, timeout: 300_000, maxBuffer: 1_048_576 });
  const pixels = JSON.parse(stdout);
  assert.deepEqual(pixels.size, [edge, edge]);
  assert.equal(pixels.bands.length, 2);
  assert(pixels.bands.every((b) => Number.isInteger(b.checksum)));
  const peakNodeKiB = process.resourceUsage().maxRSS;
  assert(peakNodeKiB < 256 * 1024, 'Node memory exceeds 256 MiB');
  console.log(JSON.stringify({ synthetic: true, edge, bands: 2, sourceBytes: sizeBytes, kitBytes: kit.sizeBytes,
    sha256: source.sha256, gdalPixelChecksums: pixels.bands.map((b) => b.checksum), peakNodeKiB, heapLimitMiB: 64, gdalCacheMiB: 32 }));
} finally { await rm(root, { recursive: true, force: true }); }
