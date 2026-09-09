import { Storage } from '@google-cloud/storage';
import type { AppConfig } from '../../core/config.js';
import { badGateway } from '../../core/errors.js';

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
}

export interface ProjectObjectStore {
  signUpload(input: { key: string; contentType: string; maxBytes: number }): Promise<SignedUpload>;
  signDownload(input: { key: string }): Promise<SignedDownload>;
  headObject(key: string): Promise<StorageObjectHead>;
  deleteObject(key: string): Promise<void>;
}

const LOCAL_HOST = 'https://local-storage.test';

function expiresAt(ttlSeconds: number): string {
  return new Date(Date.now() + ttlSeconds * 1000).toISOString();
}

export function createLocalProjectObjectStore(config: AppConfig): ProjectObjectStore {
  const objects = new Map<string, number>();
  return {
    async signUpload({ key, contentType, maxBytes }) {
      objects.set(key, maxBytes);
      return {
        url: `${LOCAL_HOST}/${encodeURI(key)}?upload=1`,
        method: 'PUT',
        headers: { 'content-type': contentType, 'x-goog-content-length-range': `0,${maxBytes}` },
        expiresAt: expiresAt(config.PROJECT_UPLOAD_URL_TTL),
      };
    },
    async signDownload({ key }) {
      return { url: `${LOCAL_HOST}/${encodeURI(key)}?download=1`, expiresAt: expiresAt(config.PROJECT_DOWNLOAD_URL_TTL) };
    },
    async headObject(key) {
      const sizeBytes = objects.get(key);
      return sizeBytes === undefined ? { exists: false, sizeBytes: 0 } : { exists: true, sizeBytes };
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
}

export function createGcsProjectObjectStore(config: AppConfig): ProjectObjectStore {
  const storage = new Storage(config.GCP_PROJECT_ID ? { projectId: config.GCP_PROJECT_ID } : {});
  const bucket = storage.bucket(config.DATAHUB_GCS_BUCKET!);
  const expiresMs = (ttlSeconds: number): number => Date.now() + ttlSeconds * 1000;

  return {
    async signUpload({ key, contentType, maxBytes }) {
      const expires = expiresMs(config.PROJECT_UPLOAD_URL_TTL);
      const lengthRange = `0,${maxBytes}`;
      try {
        const [url] = await bucket.file(key).getSignedUrl({
          version: 'v4',
          action: 'write',
          expires,
          contentType,
          extensionHeaders: { 'x-goog-content-length-range': lengthRange },
        });
        return {
          url,
          method: 'PUT',
          headers: { 'content-type': contentType, 'x-goog-content-length-range': lengthRange },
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
    async headObject(key) {
      try {
        const [metadata] = await bucket.file(key).getMetadata();
        return { exists: true, sizeBytes: Number(metadata.size ?? 0) };
      } catch (error) {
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
  return config.DATAHUB_STORAGE_DRIVER === 'gcs'
    ? createGcsProjectObjectStore(config)
    : createLocalProjectObjectStore(config);
}
