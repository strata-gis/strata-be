import { openPromise } from 'yauzl';
import { ZipFile } from 'yazl';
import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { MAX_EXPANDED_BYTES, MAX_KIT_BYTES, streamToFile } from './discovery.streams.js';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

export function safeArchiveName(name: string) {
  if (!name || name.length > 512 || name.includes('\\') || /[:\x00-\x1f]/u.test(name) || name.startsWith('/')
    || name.split('/').some((part) => part === '..' || part === '.' || /[. ]$/u.test(part))) throw new Error('Unsafe archive path');
  return name;
}
export interface ExpandedFile { path: string; name: string; sizeBytes: number; sha256: string }
export async function expandCheckedZip(path: string, directory: string, maxBytes = MAX_EXPANDED_BYTES) {
  const zip = await openPromise(path, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  const files: ExpandedFile[] = [];
  const names = new Set<string>();
  let declared = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const name = safeArchiveName(entry.fileName);
      const mode = entry.externalFileAttributes >>> 16;
      if ((mode & 0xf000) === 0xa000 || entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod)) throw new Error('Unsupported archive entry');
      const folded = name.normalize('NFC').toLowerCase();
      if (names.has(folded) || names.size >= 4096) throw new Error('Duplicate archive path or entry limit exceeded');
      names.add(folded);
      declared += entry.uncompressedSize;
      if (declared > maxBytes || entry.uncompressedSize > MAX_KIT_BYTES
        || (entry.uncompressedSize > 1_048_576 && entry.uncompressedSize > Math.max(1, entry.compressedSize) * 1000)) throw new Error('Expanded archive limit exceeded');
      if (name.endsWith('/')) continue;
      if (/\.(zip|tar|gz|7z)$/iu.test(name)) throw new Error('Nested archives are not accepted');
      const target = join(directory, name);
      await mkdir(dirname(target), { recursive: true });
      let checksum = 0;
      let size = 0;
      const hash = createHash('sha256');
      const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > entry.uncompressedSize) { callback(new Error('Archive entry size mismatch')); return; }
        checksum = crc32(chunk, checksum); hash.update(chunk); callback(null, chunk);
      } });
      await pipeline(await zip.openReadStreamPromise(entry), meter, createWriteStream(target, { flags: 'wx' }));
      if (size !== entry.uncompressedSize || checksum !== entry.crc32) throw new Error('Archive entry CRC or size mismatch');
      files.push({ path: target, name, sizeBytes: size, sha256: hash.digest('hex') });
    }
    if (!files.length) throw new Error('Empty archive');
    return files;
  } finally { zip.close(); }
}
export async function writeCheckedKit(path: string, files: Array<{ name: string; path?: string; open?: () => Readable; sizeBytes: number }>, manifest: unknown) {
  const zip = new ZipFile();
  const known = new Set<string>();
  let estimate = 22;
  for (const file of files) {
    safeArchiveName(file.name);
    if (known.has(file.name.toLowerCase())) throw new Error('Duplicate kit filename');
    known.add(file.name.toLowerCase());
    estimate += file.sizeBytes + Buffer.byteLength(file.name) * 2 + 128;
    if (estimate > MAX_KIT_BYTES) throw new Error('Whole kit exceeds 2 GiB including ZIP overhead');
    zip.addReadStreamLazy(file.name, { size: file.sizeBytes, compress: false, mtime: new Date('2026-01-01') },
      (callback) => callback(null, file.open ? file.open() : createReadStream(file.path!)));
  }
  const metadata = Buffer.from(JSON.stringify(manifest));
  if (metadata.length > 1_048_576) throw new Error('Manifest exceeds 1 MiB');
  zip.addBuffer(metadata, 'manifest.json', { compress: false, mtime: new Date('2026-01-01') });
  zip.addBuffer(Buffer.from('Strata discovery kit\nNative CRS and verification results are recorded per layer in manifest.json.\nServer raster clipping and reprojection are not performed.\n'), 'README.txt', { compress: false, mtime: new Date('2026-01-01') });
  const stream = zip.outputStream as Readable;
  zip.on('error', (error) => stream.destroy(error));
  const written = streamToFile(stream, path, MAX_KIT_BYTES);
  zip.end();
  return written;
}
