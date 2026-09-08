import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, link, unlink, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { dirname, resolve, sep } from 'node:path';
import { Storage } from '@google-cloud/storage';
import type { AppConfig } from '../../core/config.js';
import { forbidden } from '../../core/errors.js';

export interface ArtifactStorage {
  put(path: string, content: Buffer, contentType: string): Promise<void>;
  read(path: string): Promise<Buffer>;
  signedUrl(path: string, expiresAt: Date): Promise<string>;
  putStream?(path: string, content: Readable, contentType: string): Promise<void>;
  readStream?(path: string): Readable;
  delete?(path: string): Promise<void>;
  verifyLocalToken?(path: string, expires: number, token: string): boolean;
}

function safeLocalPath(root: string, path: string): string {
  const base = resolve(root);
  const target = resolve(base, path);
  if (target !== base && !target.startsWith(`${base}${sep}`)) {
    throw forbidden('Invalid artifact storage path', 'invalid_artifact_path');
  }
  return target;
}

export function createLocalArtifactStorage(config: AppConfig): ArtifactStorage {
  const sign = (path: string, expires: number) =>
    createHmac('sha256', config.TASK_HANDLER_SECRET).update(`${path}:${expires}`).digest('hex');
  return {
    async putStream(path, content) {
      const target = safeLocalPath(config.DATAHUB_LOCAL_STORAGE_PATH, path);
      await mkdir(dirname(target), { recursive: true });
      const temporary = `${target}.${randomUUID()}.partial`;
      try {
        await pipeline(content, createWriteStream(temporary, { flags: 'wx' }));
        await link(temporary, target); // Atomic publication with no overwrite.
      } finally { await unlink(temporary).catch(() => undefined); }
    },
    readStream(path) { return createReadStream(safeLocalPath(config.DATAHUB_LOCAL_STORAGE_PATH, path)); },
    delete(path) { return rm(safeLocalPath(config.DATAHUB_LOCAL_STORAGE_PATH, path), { force: true }); },
    async put(path, content) {
      const target = safeLocalPath(config.DATAHUB_LOCAL_STORAGE_PATH, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, { flag: 'wx' });
    },
    read(path) {
      return readFile(safeLocalPath(config.DATAHUB_LOCAL_STORAGE_PATH, path));
    },
    async signedUrl(path, expiresAt) {
      const expires = Math.floor(expiresAt.getTime() / 1000);
      const url = new URL('/v1/datahub/artifacts/download', config.DATAHUB_PUBLIC_BASE_URL);
      url.searchParams.set('path', path);
      url.searchParams.set('expires', String(expires));
      url.searchParams.set('token', sign(path, expires));
      return url.toString();
    },
    verifyLocalToken(path, expires, token) {
      if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return false;
      const expected = Buffer.from(sign(path, expires));
      const actual = Buffer.from(token);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },
  };
}

export function createGcsArtifactStorage(config: AppConfig): ArtifactStorage {
  const bucket = new Storage().bucket(config.DATAHUB_GCS_BUCKET!);
  return {
    async putStream(path, content, contentType) {
      await pipeline(content, bucket.file(path).createWriteStream({ resumable: true, contentType,
        preconditionOpts: { ifGenerationMatch: 0 } }));
    },
    readStream(path) { return bucket.file(path).createReadStream(); },
    async delete(path) { await bucket.file(path).delete({ ignoreNotFound: true }); },
    async put(path, content, contentType) {
      await bucket.file(path).save(content, { resumable: false, contentType, preconditionOpts: { ifGenerationMatch: 0 } });
    },
    async read(path) {
      const [content] = await bucket.file(path).download();
      return content;
    },
    async signedUrl(path, expiresAt) {
      const [url] = await bucket.file(path).getSignedUrl({ action: 'read', expires: expiresAt });
      return url;
    },
  };
}

export function createArtifactStorage(config: AppConfig): ArtifactStorage {
  return config.DATAHUB_STORAGE_DRIVER === 'gcs'
    ? createGcsArtifactStorage(config)
    : createLocalArtifactStorage(config);
}
