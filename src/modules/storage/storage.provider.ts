import type { AppConfig } from '../../core/config.js';
import { createGcsStorageProvider } from './storage.gcs.js';
import { createLocalStorageProvider } from './storage.local.js';

/**
 * Object-storage seam for "save project to cloud". The backend never proxies project bytes — it
 * issues short-lived presigned URLs the desktop uses to PUT/GET directly against the bucket, and
 * verifies the uploaded object (existence + size) on commit. Drivers are selected by config
 * (STORAGE_PROVIDER), mirroring the task-queue / embeddings / search provider seams.
 */
export interface SignedUpload {
  url: string;
  method: 'PUT';
  /** Headers the client MUST replay on the PUT for the signature (and size cap) to hold. */
  headers: Record<string, string>;
  expiresAt: string; // ISO-8601
}

export interface SignedDownload {
  url: string;
  expiresAt: string; // ISO-8601
}

export interface StorageObjectHead {
  exists: boolean;
  sizeBytes: number;
}

export interface StorageProvider {
  /** Presigned PUT for a single object. `maxBytes` caps the upload at the storage layer. */
  signUpload(input: { key: string; contentType: string; maxBytes: number }): Promise<SignedUpload>;
  /** Presigned GET for a single object. */
  signDownload(input: { key: string }): Promise<SignedDownload>;
  /** Object metadata used to verify a commit and read the authoritative byte size. */
  headObject(key: string): Promise<StorageObjectHead>;
  /** Best-effort delete (no error if the object is already gone). */
  deleteObject(key: string): Promise<void>;
}

export function createStorageProvider(config: AppConfig): StorageProvider {
  return config.STORAGE_PROVIDER === 'gcs'
    ? createGcsStorageProvider(config)
    : createLocalStorageProvider(config);
}
