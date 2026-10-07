import { Storage } from '@google-cloud/storage';
import { Readable } from 'node:stream';
import type { AppConfig } from '../../core/config.js';
import { badGateway } from '../../core/errors.js';
import { digestReadable } from '../../core/object-digest.js';

export interface SignedUpload {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}

export interface SignedDownload {
  url: string;
  expiresAt: string;
}

export interface DrawingObjectStore {
  signUpload(input: { key: string; contentType: string; maxBytes: number }): Promise<SignedUpload>;
  signDownload(input: { key: string }): Promise<SignedDownload>;
  inspectObject(key: string, maxBytes: number): Promise<{ exists: boolean; sizeBytes: number; sha256?: string }>;
  readObject(key: string): Promise<Buffer | null>;
  writeObject(key: string, body: Buffer, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

const LOCAL_HOST = 'https://local-storage.test';

function expiresAt(ttlSeconds: number): string {
  return new Date(Date.now() + ttlSeconds * 1000).toISOString();
}

export function createLocalDrawingObjectStore(config: AppConfig) {
  const objects = new Map<string, Buffer>();
  const store: DrawingObjectStore & { putForTest(key: string, content: Buffer): Promise<void> } = {
    async signUpload({ key, contentType }) {
      return {
        url: `${LOCAL_HOST}/${encodeURI(key)}?upload=1`,
        method: 'PUT',
        headers: { 'content-type': contentType },
        expiresAt: expiresAt(config.PROJECT_UPLOAD_URL_TTL),
      };
    },
    async signDownload({ key }) {
      return { url: `${LOCAL_HOST}/${encodeURI(key)}?download=1`, expiresAt: expiresAt(config.PROJECT_DOWNLOAD_URL_TTL) };
    },
    async inspectObject(key, maxBytes) {
      const content = objects.get(key);
      if (!content) return { exists: false, sizeBytes: 0 };
      const digest = await digestReadable(Readable.from(content), maxBytes);
      return { exists: true, ...digest };
    },
    async readObject(key) {
      return objects.get(key) ?? null;
    },
    async writeObject(key, body) {
      objects.set(key, body);
    },
    async deleteObject(key) {
      objects.delete(key);
    },
    async putForTest(key, content) {
      objects.set(key, content);
    },
  };
  return store;
}

export function createGcsDrawingObjectStore(config: AppConfig): DrawingObjectStore {
  const storage = new Storage(config.GCP_PROJECT_ID ? { projectId: config.GCP_PROJECT_ID } : {});
  const bucket = storage.bucket(config.DATAHUB_GCS_BUCKET!);
  const expiresMs = (ttlSeconds: number): number => Date.now() + ttlSeconds * 1000;

  return {
    async signUpload({ key, contentType }) {
      const expires = expiresMs(config.PROJECT_UPLOAD_URL_TTL);
      try {
        const [url] = await bucket.file(key).getSignedUrl({
          version: 'v4',
          action: 'write',
          expires,
          contentType,
          queryParams: { ifGenerationMatch: '0' },
        });
        return { url, method: 'PUT', headers: { 'content-type': contentType }, expiresAt: new Date(expires).toISOString() };
      } catch {
        throw badGateway('Storage upload signing failed', 'storage_sign_failed');
      }
    },
    async signDownload({ key }) {
      const expires = expiresMs(config.PROJECT_DOWNLOAD_URL_TTL);
      try {
        const [url] = await bucket.file(key).getSignedUrl({ version: 'v4', action: 'read', expires });
        return { url, expiresAt: new Date(expires).toISOString() };
      } catch {
        throw badGateway('Storage download signing failed', 'storage_sign_failed');
      }
    },
    async inspectObject(key, maxBytes) {
      try {
        const file = bucket.file(key);
        const [metadata] = await file.getMetadata();
        const metadataSize = Number(metadata.size ?? 0);
        if (metadataSize > maxBytes) return { exists: true, sizeBytes: metadataSize };
        const digest = await digestReadable(file.createReadStream(), maxBytes);
        return { exists: true, ...digest };
      } catch (error) {
        if ((error as { isAppError?: boolean }).isAppError) throw error;
        if ((error as { code?: number }).code === 404) return { exists: false, sizeBytes: 0 };
        throw badGateway('Storage head request failed', 'storage_head_failed');
      }
    },
    async readObject(key) {
      try {
        const [content] = await bucket.file(key).download();
        return content;
      } catch (error) {
        if ((error as { code?: number }).code === 404) return null;
        throw badGateway('Storage read failed', 'storage_read_failed');
      }
    },
    async writeObject(key, body, contentType) {
      try {
        await bucket.file(key).save(body, { contentType, resumable: false });
      } catch {
        throw badGateway('Storage write failed', 'storage_write_failed');
      }
    },
    async deleteObject(key) {
      try {
        await bucket.file(key).delete({ ignoreNotFound: true });
      } catch {
        throw badGateway('Storage delete request failed', 'storage_delete_failed');
      }
    },
  };
}

export function createDrawingObjectStore(config: AppConfig): DrawingObjectStore {
  return config.DATAHUB_STORAGE_DRIVER === 'gcs'
    ? createGcsDrawingObjectStore(config)
    : createLocalDrawingObjectStore(config);
}
