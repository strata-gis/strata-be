import { createFilesystemProjectObjectStore } from './projects.filesystem-storage.js';
import { Storage } from '@google-cloud/storage';
import type { AppConfig } from '../../core/config.js';
import { badGateway } from '../../core/errors.js';
import { digestReadable } from '../../core/object-digest.js';
import { Readable } from 'node:stream';

/**
 * Object-store seam for "save project to cloud". Reuses DATAHUB_STORAGE_DRIVER and the Data Hub
 * GCS bucket so project bytes do not introduce a second provider. The backend never proxies .qgz
 * bytes: it signs short-lived PUT/GET URLs and verifies the object on commit.
 */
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

export interface StorageObjectHead {
  exists: boolean;
  sizeBytes: number;
  sha256?: string;
}

export interface ProjectObjectStore {
  signUpload(input: { key: string; contentType: string; maxBytes: number }): Promise<SignedUpload>;
  signDownload(input: { key: string }): Promise<SignedDownload>;
  inspectObject(key: string, maxBytes: number): Promise<StorageObjectHead>;
  deleteObject(key: string): Promise<void>;
}

const LOCAL_HOST = 'https://local-storage.test';

function expiresAt(ttlSeconds: number): string {
  return new Date(Date.now() + ttlSeconds * 1000).toISOString();
}

export function createLocalProjectObjectStore(config: AppConfig) {
  const objects = new Map<string, Buffer>();
  return {
    async signUpload({ key, contentType }: { key: string; contentType: string; maxBytes: number }) {
      return {
        url: `${LOCAL_HOST}/${encodeURI(key)}?upload=1`,
        method: 'PUT' as const,
        headers: { 'content-type': contentType },
        expiresAt: expiresAt(config.PROJECT_UPLOAD_URL_TTL),
      };
    },
    async signDownload({ key }: { key: string }) {
      return { url: `${LOCAL_HOST}/${encodeURI(key)}?download=1`, expiresAt: expiresAt(config.PROJECT_DOWNLOAD_URL_TTL) };
    },
    async inspectObject(key: string, maxBytes: number) {
      const content = objects.get(key);
      if (!content) return { exists: false, sizeBytes: 0 };
      const digest = await digestReadable(Readable.from(content), maxBytes);
      return { exists: true, ...digest };
    },
    async deleteObject(key: string) {
      objects.delete(key);
    },
    async putForTest(key: string, content: Buffer) {
      if (objects.has(key)) throw new Error('Object already exists');
      objects.set(key, content);
    },
  };
}

export function createGcsProjectObjectStore(config: AppConfig): ProjectObjectStore {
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
        return {
          url,
          method: 'PUT',
          headers: { 'content-type': contentType },
          expiresAt: new Date(expires).toISOString(),
        };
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
        if (metadataSize > maxBytes) {
          return { exists: true, sizeBytes: metadataSize };
        }
        const digest = await digestReadable(file.createReadStream(), maxBytes);
        return { exists: true, ...digest };
      } catch (error) {
        if ((error as { isAppError?: boolean }).isAppError) throw error;
        if ((error as { code?: number }).code === 404) {
          return { exists: false, sizeBytes: 0 };
        }
        throw badGateway('Storage head request failed', 'storage_head_failed');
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

export function createProjectObjectStore(config: AppConfig): ProjectObjectStore {
  if (config.DATAHUB_STORAGE_DRIVER === 'filesystem') return createFilesystemProjectObjectStore(config);
  return config.DATAHUB_STORAGE_DRIVER === 'gcs'
    ? createGcsProjectObjectStore(config)
    : createLocalProjectObjectStore(config);
}
