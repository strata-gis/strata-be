import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { payloadTooLarge } from './errors.js';

export async function digestReadable(stream: Readable, maxBytes: number) {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      sizeBytes += buffer.length;
      if (sizeBytes > maxBytes) {
        throw payloadTooLarge('Stored object exceeds the authorized byte limit', 'object_too_large');
      }
      hash.update(buffer);
    }
    return { sizeBytes, sha256: hash.digest('hex') };
  } finally {
    stream.destroy();
  }
}
