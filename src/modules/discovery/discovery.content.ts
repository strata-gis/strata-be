import { Readable } from 'node:stream';
import { RandomAccessReader, fromRandomAccessReaderPromise, validateFileName } from 'yauzl';
import { openPublicStream } from '../../core/public-http.js';
import type { ContentAssessment } from './discovery.assessment.js';
import { safeArchiveName } from './discovery.zip.js';
import { MAX_EXPANDED_BYTES, MAX_KIT_BYTES } from './discovery.streams.js';

export const DISTRIBUTION_PROBE_LIMIT = 1_048_576;
export const PLAN_PROBE_LIMIT = 16_777_216;
export interface ProbeOptions {
  signal?: AbortSignal;
  open?: typeof openPublicStream;
  reserve?: (bytes: number) => Promise<boolean>;
}
export function createContentProbe(options: ProbeOptions = {}) {
  let planReserved = 0;
  return async (url: string, totalSize?: number, etag?: string): Promise<ContentAssessment> => {
    let reserved = 0;
    let bytesRead = 0;
    const result = (kind: ContentAssessment['kind'], status: ContentAssessment['status'], reason: string): ContentAssessment => ({ kind, status, reason, bytesRead });
    async function range(start: number, end: number) {
      const count = end - start;
      if (count <= 0 || reserved + count > DISTRIBUTION_PROBE_LIMIT || planReserved + count > PLAN_PROBE_LIMIT) throw new Error('Preview inspection byte limit reached');
      reserved += count; planReserved += count;
      if (options.reserve && !await options.reserve(count)) throw new Error('Persistent preview inspection byte limit reached');
      const response = await (options.open ?? openPublicStream)(url, { signal: options.signal,
        headers: { Range: `bytes=${start}-${end - 1}`, ...(etag && !etag.startsWith('W/') ? { 'If-Range': etag } : {}) } });
      try {
        const declared = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(String(response.headers['content-range'] ?? ''));
        if (response.statusCode !== 206 || !declared || Number(declared[1]) !== start || Number(declared[2]) !== end - 1
          || (totalSize && Number(declared[3]) !== totalSize)) throw new Error('Server did not honor the preview byte range');
        if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') throw new Error('Encoded preview response rejected');
        totalSize ??= Number(declared[3]);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > count) throw new Error('Preview response exceeds requested range');
          bytesRead += chunk.length;
          chunks.push(Buffer.from(chunk));
        }
        if (size !== count) throw new Error('Truncated preview byte range');
        return Buffer.concat(chunks);
      } finally { response.destroy(); }
    }
    try {
      const header = await range(0, Math.min(totalSize ?? 512, 512));
      if (header.subarray(0, 2).toString() === 'PK' && totalSize) {
        // Adapt the library's stateful reader with a function; never buffer the whole remote archive.
        const reader = Reflect.construct(RandomAccessReader, []) as RandomAccessReader;
        reader._readStreamForRange = (start, end) => Readable.from((async function* () { yield await range(start, end); })());
        const zip = await fromRandomAccessReaderPromise(reader, totalSize, { lazyEntries: true, strictFileNames: true });
        const names = new Set<string>();
        let expanded = 0;
        try {
          for await (const entry of zip.eachEntry()) {
            try { safeArchiveName(entry.fileName); } catch { return result('unknown', 'rejected', 'Unsafe archive path'); }
            const folded = entry.fileName.normalize('NFC').toLowerCase();
            if (validateFileName(entry.fileName) || entry.isEncrypted() || names.has(folded)
              || ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 || ![0, 8].includes(entry.compressionMethod)
              || /\.(zip|tar|gz|7z)$/iu.test(entry.fileName)) return result('unknown', 'rejected', 'Unsafe or unsupported archive entry');
            names.add(folded); expanded += entry.uncompressedSize;
            if (names.size > 4096 || expanded > MAX_EXPANDED_BYTES || entry.uncompressedSize > MAX_KIT_BYTES
              || (entry.uncompressedSize > 1_048_576 && entry.uncompressedSize > Math.max(1, entry.compressedSize) * 1000)) return result('unknown', 'rejected', 'Archive structure exceeds extraction limits');
          }
        } finally { zip.close(); }
        const vector = [...names].some((name) => /\.(geojson|gpkg)$/u.test(name) || (name.endsWith('.shp')
          && ['shx', 'dbf', 'prj'].every((ext) => names.has(name.replace(/shp$/u, ext)))));
        const raster = [...names].some((name) => /\.tiff?$/u.test(name));
        const tabular = [...names].some((name) => /\.(csv|json|xlsx?|parquet)$/u.test(name));
        if (vector || raster) return { ...result(tabular || (vector && raster) ? 'mixed' : vector ? 'vector' : 'raster', 'identified',
          tabular ? 'GIS and table members identified; geographic linkage is not demonstrated' : 'GIS archive members identified; full validation follows acquisition'),
          ...(tabular ? { hasUnlinkedTables: true } : {}) };
        if (tabular && [...names].every((name) => /\/$|\.(csv|json|xlsx?|parquet|txt|md|pdf|xml)$/u.test(name))) return result('table', 'identified', 'Table requires a geographic join');
        return result('unknown', 'unverified', 'Archive has no identified supported GIS structure');
      }
      if (header.subarray(0, 16).toString() === 'SQLite format 3\0' && header.length >= 72 && header.subarray(68, 72).toString() === 'GPKG') return result('vector', 'identified', 'GeoPackage signature identified; full validation pending');
      if (header.length >= 4 && [0x002a4949, 0x002b4949, 0x2a004d4d, 0x2b004d4d].includes(header.readUInt32LE(0))) return result('raster', 'identified', 'TIFF signature identified; georeferencing pending');
      const text = header.toString('utf8').trimStart();
      if (/^\{\s*"type"\s*:\s*"(?:FeatureCollection|Feature)"/u.test(text)) return result('vector', 'identified', 'GeoJSON signature identified; full validation pending');
      if (/^<(?:!doctype html|html)/iu.test(text)) return result('unknown', 'rejected', 'HTML page is not a GIS distribution');
      return result('unknown', 'unverified', 'Supported GIS content could not be identified within preview limits');
    } catch (error) { return result('unknown', 'unverified', String(error)); }
  };
}
