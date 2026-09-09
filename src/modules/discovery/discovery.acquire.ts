import { open, rename, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openPublicStream } from '../../core/public-http.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import type { SelectionItem } from './discovery.requests.repository.js';
import { streamToFile } from './discovery.streams.js';
import { expandCheckedZip, type ExpandedFile } from './discovery.zip.js';
import { inspectGisFiles, type GisInspection } from './discovery.gdal.js';
import { wfsFeatureStream } from './discovery.wfs-stream.js';
import type { Bbox } from '../datahub/spatial.js';
import type { ContentAssessment } from './discovery.assessment.js';
export interface AcquisitionProgress { transferredBytes: number; content?: ContentAssessment }

export interface AcquiredCandidate {
  files: ExpandedFile[]; inspections: GisInspection[]; transferredBytes: number;
  truncated: boolean; acquiredAt: string; originalSha256?: string;
  wfs?: { numberMatched?: number; featureCount: number; pages: number; filterNativeCrs?: string; filterEnvelope?: Bbox; envelopeOnlyFeatures?: number };
}
async function fileKind(path: string) {
  const handle = await open(path, 'r');
  const header = Buffer.alloc(64);
  try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
  if (header.readUInt16LE(0) === 0x4b50) return 'zip';
  if (header.subarray(0, 16).toString() === 'SQLite format 3\0') return 'gpkg';
  if ([0x002a4949, 0x002b4949, 0x2a004d4d, 0x2b004d4d].includes(header.readUInt32LE(0))) return 'tif';
  if (header.toString().trimStart().startsWith('{')) return 'geojson';
  throw new Error('Unsupported GIS file signature');
}
async function download(url: string, signal: AbortSignal) {
  const response = await openPublicStream(url, { signal, timeoutMs: 300_000 });
  if (response.statusCode !== 200) { response.destroy(); throw new Error(`Download HTTP ${response.statusCode}`); }
  if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
    response.destroy(); throw new Error('Encoded downloads are not supported');
  }
  return response;
}
export async function acquireWithRetry(candidate: DiscoveryCandidate, selection: SelectionItem,
  directory: string, bbox: Bbox, signal: AbortSignal, localTest = false, progress: AcquisitionProgress = { transferredBytes: 0 }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remaining = selection.maxBytes - progress.transferredBytes;
    if (selection.mode === 'file' && remaining <= 0) throw new Error('Authorized acquisition byte budget exhausted');
    try { return await acquireCandidate(candidate, { ...selection, maxBytes: remaining }, directory, bbox, signal, localTest, progress); }
    catch (error) {
      if (attempt === 2 || candidate.distribution.protocol === 'WFS' || !/timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP (429|5\d\d)/iu.test(String(error))) throw error;
      await rm(directory, { recursive: true, force: true });
      await delay(500 * 2 ** attempt, undefined, { signal });
    }
  }
  throw new Error('Acquisition attempts exhausted');
}
export async function acquireCandidate(candidate: DiscoveryCandidate, selection: SelectionItem,
  directory: string, bbox: Bbox, signal: AbortSignal, localTest = false, progress: AcquisitionProgress = { transferredBytes: 0 }): Promise<AcquiredCandidate> {
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, 'download.bin');
  const d = candidate.distribution;
  if (selection.mode === 'service') return { files: [], inspections: [], transferredBytes: 0, truncated: false, acquiredAt: new Date().toISOString() };
  if (d.protocol === 'WFS') {
    if (!d.typeName) throw new Error('WFS identifier missing');
    const stream = wfsFeatureStream(d.url, d.typeName, bbox, signal, { localTest, nativeCrs: d.nativeCrs });
    const path = join(directory, 'data.geojson');
    const meter = await streamToFile(stream.stream, path, selection.maxBytes, signal, (n) => { progress.transferredBytes += n; });
    const files = [{ path, name: 'data.geojson', ...meter }];
    return { files, inspections: await inspectGisFiles(files), transferredBytes: meter.sizeBytes,
      originalSha256: meter.sha256, wfs: stream.summary, truncated: stream.summary.truncated, acquiredAt: new Date().toISOString() };
  }
  const response = await download(d.url, signal);
  const declared = Number(response.headers['content-length']);
  if (declared > selection.maxBytes) { response.destroy(); throw new Error('File exceeds authorized byte limit'); }
  const meter = await streamToFile(response, temporary, selection.maxBytes, signal, (n) => { progress.transferredBytes += n; });
  const kind = await fileKind(temporary);
  const path = join(directory, `data.${kind}`);
  await rename(temporary, path);
  const files = kind === 'zip' ? await expandCheckedZip(path, join(directory, 'expanded')) : [{ path, name: `data.${kind}`, ...meter }];
  const hasUnlinkedTables = files.some((f) => /\.(csv|json|xlsx?|parquet)$/iu.test(f.name));
  const tabular = hasUnlinkedTables
    && files.every((f) => /\.(csv|json|xlsx?|parquet|txt|md|pdf|xml)$/iu.test(f.name));
  progress.content = { kind: tabular ? 'table' : hasUnlinkedTables ? 'mixed' : 'unknown', status: tabular ? 'identified' : 'unverified', hasUnlinkedTables,
    bytesRead: progress.transferredBytes, reason: tabular ? 'Acquired table requires a geographic join' : 'Full GIS validation pending' };
  const inspections = await inspectGisFiles(files);
  return { files: files.filter((file) => /\.(shp|shx|dbf|prj|cpg|qix|sbn|sbx|tiff?|gpkg|geojson)$/iu.test(file.name)),
    inspections, transferredBytes: progress.transferredBytes, originalSha256: meter.sha256,
    truncated: false, acquiredAt: new Date().toISOString() };
}
