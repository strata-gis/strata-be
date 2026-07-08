import { Storage } from '@google-cloud/storage';
import type { AppConfig } from '../../core/config.js';
import { badGateway } from '../../core/errors.js';
import type { StorageProvider } from './storage.provider.js';

/**
 * Google Cloud Storage driver. Issues V4 presigned PUT/GET URLs against an EU-region bucket, reusing
 * the ambient GCP credentials (GOOGLE_APPLICATION_CREDENTIALS or Workload Identity + the
 * iam.serviceAccountTokenCreator role) already used for Cloud Tasks. The `x-goog-content-length-range`
 * extension header caps the upload at the storage layer so a client cannot exceed its declared size.
 */
export function createGcsStorageProvider(config: AppConfig): StorageProvider {
  const storage = new Storage(config.GCP_PROJECT_ID ? { projectId: config.GCP_PROJECT_ID } : {});
  const bucket = storage.bucket(config.STORAGE_BUCKET);
  const expiresMs = (ttlSeconds: number): number => Date.now() + ttlSeconds * 1000;

  return {
    async signUpload({ key, contentType, maxBytes }) {
      const expires = expiresMs(config.STORAGE_UPLOAD_URL_TTL);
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
      const expires = expiresMs(config.STORAGE_DOWNLOAD_URL_TTL);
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
