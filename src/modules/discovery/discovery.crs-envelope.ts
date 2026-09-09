import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { Bbox } from '../datahub/spatial.js';
import { object } from '../datahub/connectors/catalog.types.js';

const exec = promisify(execFile);
const verified2d = new Set(['EPSG:4326']);
async function verifyTwoDimensions(crs: string, signal?: AbortSignal) {
  if (verified2d.has(crs)) return;
  const result = await exec('gdalsrsinfo', ['-o', 'PROJJSON', crs], { signal, timeout: 30_000, maxBuffer: 131_072, encoding: 'utf8' });
  const definition = object(JSON.parse(result.stdout));
  const axes = object(definition.coordinate_system).axis;
  if (!['ProjectedCRS', 'GeographicCRS'].includes(String(definition.type)) || !Array.isArray(axes) || axes.length !== 2) throw new Error('Envelope verification requires a 2D geographic or projected CRS');
  if (verified2d.size < 256) verified2d.add(crs);
}

export function normalizedEpsg(value: string) {
  if (['ogc:crs84', 'crs84', 'urn:ogc:def:crs:ogc:1.3:crs84', 'urn:ogc:def:crs:ogc::crs84',
    'urn:ogc:def:crs:crs::84', 'http://www.opengis.net/def/crs/ogc/1.3/crs84',
    'https://www.opengis.net/def/crs/ogc/1.3/crs84'].includes(value.toLowerCase())) return 'EPSG:4326';
  const code = value.match(/^EPSG:(\d+)$/iu)?.[1]
    ?? value.match(/^urn:ogc:def:crs:EPSG:[^:]*:(\d+)$/iu)?.[1]
    ?? value.match(/^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\/(\d+)$/iu)?.[1];
  return code ? `EPSG:${code}` : undefined;
}
export async function transformEnvelope(extent: Bbox, source: string, target: string, signal?: AbortSignal): Promise<Bbox> {
  if (!/^EPSG:\d+$/u.test(source) || !/^EPSG:\d+$/u.test(target)) throw new Error('Extent transformation requires identified EPSG CRSs');
  await verifyTwoDimensions(source, signal); await verifyTwoDimensions(target, signal);
  if (source === target) return [...extent];
  const [west, south, east, north] = extent;
  const points: number[][] = [];
  for (let i = 0; i <= 20; i++) {
    const x = west + (east - west) * i / 20; const y = south + (north - south) * i / 20;
    points.push([x, south], [x, north], [west, y], [east, y]);
  }
  const output = await new Promise<number[][]>((resolve, reject) => {
    const process = spawn('gdaltransform', ['-s_srs', source, '-t_srs', target, '-output_xy'],
      { signal, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    process.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); if (stdout.length > 32_768) process.kill(); });
    process.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(0, 2048); });
    process.on('error', reject); process.stdin.on('error', reject);
    process.on('close', (code) => {
      if (code !== 0) { reject(new Error(`Extent transformation failed: ${stderr}`)); return; }
      const transformed = stdout.trim().split('\n').map((line) => line.trim().split(/\s+/u).map(Number));
      if (transformed.length !== points.length || transformed.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) reject(new Error('Invalid extent transformation'));
      else resolve(transformed);
    });
    process.stdin.end(points.map((p) => p.join(' ')).join('\n') + '\n');
  });
  return [Math.min(...output.map((p) => p[0]!)), Math.min(...output.map((p) => p[1]!)),
    Math.max(...output.map((p) => p[0]!)), Math.max(...output.map((p) => p[1]!))];
}
