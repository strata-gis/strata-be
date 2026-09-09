import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Transform, Readable } from 'node:stream';
import { join, dirname, resolve } from 'node:path';
import { openPromise } from 'yauzl';
import { array, object, type Json } from './runtime.js';
const exec = promisify(execFile);

// Independent checks of the delivered bytes, not the worker's own inspection helpers.
export async function evaluateKit(artifact: Json, directory: string) {
  await mkdir(directory, { recursive: true });
  const response = await fetch(String(artifact.downloadUrl), { signal: AbortSignal.timeout(300_000) });
  assert.equal(response.status, 200);
  const sha = createHash('sha256');
  let bytes = 0;
  const zipPath = join(directory, 'kit.zip');
  await pipeline(Readable.fromWeb(response.body!), new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length; sha.update(chunk); done(null, chunk);
  } }), createWriteStream(zipPath, { flags: 'wx' }));
  assert.equal(bytes, Number(artifact.sizeBytes));
  assert.equal(sha.digest('hex'), artifact.sha256);
  await exec('unzip', ['-t', zipPath], { timeout: 30_000, maxBuffer: 2_097_152 });
  const zip = await openPromise(zipPath, { lazyEntries: true, strictFileNames: true });
  const files = new Map<string, { sha256: string; bytes: number; path: string }>();
  try {
    for await (const entry of zip.eachEntry()) {
      const path = resolve(directory, entry.fileName);
      assert(path.startsWith(resolve(directory) + '/') && !entry.fileName.includes('\\'));
      if (entry.fileName.endsWith('/')) continue;
      await mkdir(dirname(path), { recursive: true });
      const hash = createHash('sha256'); let size = 0;
      await pipeline(await zip.openReadStreamPromise(entry), new Transform({ transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk); size += chunk.length; done(null, chunk);
      } }), createWriteStream(path, { flags: 'wx' }));
      files.set(entry.fileName, { sha256: hash.digest('hex'), bytes: size, path });
    }
  } finally { zip.close(); }
  const manifest = object(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')));
  for (const value of array(manifest.files)) {
    const expected = object(value);
    const file = files.get(String(expected.path));
    assert(file, `Manifest file missing: ${expected.path}`);
    assert.equal(file.sha256, expected.sha256);
    assert.equal(file.bytes, expected.sizeBytes);
  }
  const layers = [];
  for (const value of array(manifest.layers)) {
    const layer = object(value);
    if (layer.mode === 'service') { layers.push({ title: layer.title, mode: 'service', opened: false }); continue; }
    const name = String(layer.path ?? layer.filename ?? layer.file);
    const file = files.get(name);
    assert(file, `Manifest file missing: ${name}`);
    const raster = /\.tiff?$/iu.test(name);
    const { stdout } = await exec(raster ? 'gdalinfo' : 'ogrinfo', raster ? ['-json', file.path] : ['-json', '-so', '-al', file.path],
      { timeout: 60_000, maxBuffer: 8_388_608, env: { ...process.env, GDAL_CACHEMAX: '32', GDAL_PAM_ENABLED: 'NO' } });
    const inspection = object(JSON.parse(stdout));
    assertGisMetadata(layer, inspection);
    layers.push({ title: layer.title, mode: 'file', opened: true, metadataMatches: true, nativeCrs: layer.nativeCrs,
      bytes: file.bytes, featureCount: layer.featureCount, inspection });
  }
  return { bytes, zipCrcPassed: true, artifactHashPassed: true, manifest, layers };
}

export function assertGisMetadata(layer: Json, inspection: Json) {
  const sublayers = array(layer.sublayers);
  const vectors = array(inspection.layers).map(object).filter(l => !sublayers.length || sublayers.includes(l.name));
  const systems = layer.kind === 'raster' ? [object(inspection.coordinateSystem)]
    : vectors.flatMap(l => array(l.geometryFields).map(g => object(object(g).coordinateSystem)));
  assert(systems.length > 0, 'GDAL must provide a coordinate system');
  for (const system of systems) {
    const id = object(object(system.projjson).id);
    const epsg = [...String(system.wkt ?? '').matchAll(/(?:ID|AUTHORITY)\s*\[\s*"EPSG"\s*,\s*"?(\d+)/gu)].at(-1)?.[1];
    const crs = id.authority && id.code ? `${id.authority}:${id.code}` : epsg ? `EPSG:${epsg}` : system.wkt;
    assert.equal(crs, layer.nativeCrs, 'Manifest CRS must match independent GDAL inspection');
  }
  if (layer.kind === 'vector') {
    assert.equal(vectors.reduce((sum, l) => sum + Number(l.featureCount), 0), layer.featureCount);
    assert.equal(vectors.length, 1, 'The manifest must describe each vector sublayer independently');
    const extent = array(object(array(vectors[0]!.geometryFields)[0]).extent);
    assert.equal(extent.length, 4);
    extent.forEach((coordinate, index) => assert(Math.abs(Number(coordinate) - Number(array(layer.extent)[index])) < 1e-7,
      'Manifest extent must match independent GDAL inspection'));
  }
}
