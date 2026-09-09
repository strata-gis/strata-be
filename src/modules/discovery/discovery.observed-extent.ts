import { spawn } from 'node:child_process';
import type { GisInspection } from './discovery.gdal.js';
import { intersects, type Bbox } from '../datahub/spatial.js';

async function geographicEnvelope(layer: GisInspection, signal?: AbortSignal): Promise<Bbox> {
  const [west, south, east, north] = layer.extent as Bbox;
  const points: number[][] = [];
  for (let i = 0; i <= 20; i++) {
    const x = west + (east - west) * i / 20; const y = south + (north - south) * i / 20;
    points.push([x, south], [x, north], [west, y], [east, y]);
  }
  const output = layer.nativeCrs === 'EPSG:4326' ? points : await new Promise<number[][]>((resolve, reject) => {
    if (!/^EPSG:\d+$/u.test(layer.nativeCrs)) { reject(new Error('Observed extent requires an identified EPSG CRS')); return; }
    const process = spawn('gdaltransform', ['-s_srs', layer.nativeCrs, '-t_srs', 'EPSG:4326', '-output_xy'],
      { signal, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    process.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); if (stdout.length > 32_768) process.kill(); });
    process.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(0, 2048); });
    process.on('error', reject);
    process.stdin.on('error', reject);
    process.on('close', (code) => {
      if (code !== 0) { reject(new Error(`Extent transformation failed: ${stderr}`)); return; }
      const transformed = stdout.trim().split('\n').map((line) => line.trim().split(/\s+/u).map(Number));
      if (transformed.length !== points.length || transformed.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) reject(new Error('Invalid observed extent transformation'));
      else resolve(transformed);
    });
    process.stdin.end(points.map((p) => p.join(' ')).join('\n') + '\n');
  });
  const bbox: Bbox = [Math.min(...output.map((p) => p[0]!)), Math.min(...output.map((p) => p[1]!)),
    Math.max(...output.map((p) => p[0]!)), Math.max(...output.map((p) => p[1]!))];
  // Point and line datasets can have a zero-area envelope; preserve it.
  if (bbox.some((v) => !Number.isFinite(v)) || bbox[0] < -180 || bbox[2] > 180 || bbox[1] < -90 || bbox[3] > 90) throw new Error('Observed extent is invalid in EPSG:4326');
  return bbox;
}
export async function verifyObservedExtents(layers: GisInspection[], aoi: Bbox, signal?: AbortSignal) {
  for (const layer of layers) {
    layer.observedGeographicExtent = await geographicEnvelope(layer, signal);
    if (!intersects(layer.observedGeographicExtent as Bbox, aoi)) throw new Error(`Acquired layer is geographically incompatible with the AOI: ${layer.path}`);
    layer.checks.push('observed_extent_intersects_aoi');
  }
}
