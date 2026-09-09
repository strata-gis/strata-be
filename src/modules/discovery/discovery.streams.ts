import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';

export const MAX_KIT_BYTES = 2 * 1024 ** 3;
export const MAX_EXPANDED_BYTES = 4 * 1024 ** 3;
export function verifiedStream(input: Readable, expected: { sizeBytes: number; sha256: string }) {
  const hash = createHash('sha256');
  let size = 0;
  const output = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    size += chunk.length; hash.update(chunk);
    callback(size > expected.sizeBytes ? new Error('Stored layer size changed') : null, chunk);
  }, flush(callback) {
    callback(size !== expected.sizeBytes || hash.digest('hex') !== expected.sha256 ? new Error('Stored layer hash mismatch') : null);
  } });
  input.on('error', (error) => output.destroy(error));
  output.once('close', () => input.destroy());
  return input.pipe(output);
}
export function cappedHash(maxBytes: number, onBytes?: (bytes: number) => void) {
  const hash = createHash('sha256');
  let size = 0;
  const stream = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    size += chunk.length;
    onBytes?.(chunk.length);
    if (size > maxBytes) { callback(new Error('Authorized byte limit exceeded')); return; }
    hash.update(chunk); callback(null, chunk);
  } });
  return { stream, result: () => ({ sizeBytes: size, sha256: hash.digest('hex') }) };
}
export async function streamToFile(stream: Readable, path: string, maxBytes: number, signal?: AbortSignal, onBytes?: (bytes: number) => void) {
  const meter = cappedHash(maxBytes, onBytes);
  await pipeline(stream, meter.stream, createWriteStream(path, { flags: 'wx' }), { signal });
  return meter.result();
}
export async function storeFile(storage: ArtifactStorage, localPath: string, storagePath: string, sha256: string, contentType: string) {
  if (!storage.putStream || !storage.readStream || !storage.delete) throw new Error('Discovery requires streaming artifact storage');
  try { await storage.putStream(storagePath, createReadStream(localPath), contentType); }
  catch (error) {
    if (!['EEXIST', 412].includes((error as { code: string | number }).code)) throw error;
    const hash = createHash('sha256');
    for await (const chunk of storage.readStream(storagePath)) hash.update(chunk);
    if (hash.digest('hex') !== sha256) throw new Error('Existing artifact hash mismatch');
  }
}
