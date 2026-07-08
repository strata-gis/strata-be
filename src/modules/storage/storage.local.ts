import type { AppConfig } from '../../core/config.js';
import type { StorageProvider } from './storage.provider.js';

const LOCAL_HOST = 'https://local-storage.test';

/**
 * In-process fake bucket for dev/CI. Signs deterministic URLs (never dialed) and records the
 * declared size at upload time so `headObject` can answer a subsequent commit — modelling a
 * successful client PUT without any network. Mirrors the local task-queue adapter's role.
 * The single instance is created in app wiring and injected, so uploads and commits share state.
 */
export function createLocalStorageProvider(config: AppConfig): StorageProvider {
  const objects = new Map<string, number>(); // key -> declared sizeBytes
  const expiresAt = (ttlSeconds: number): string => new Date(Date.now() + ttlSeconds * 1000).toISOString();

  return {
    async signUpload({ key, contentType, maxBytes }) {
      objects.set(key, maxBytes);
      return {
        url: `${LOCAL_HOST}/${encodeURI(key)}?upload=1`,
        method: 'PUT',
        headers: { 'content-type': contentType, 'x-goog-content-length-range': `0,${maxBytes}` },
        expiresAt: expiresAt(config.STORAGE_UPLOAD_URL_TTL),
      };
    },

    async signDownload({ key }) {
      return {
        url: `${LOCAL_HOST}/${encodeURI(key)}?download=1`,
        expiresAt: expiresAt(config.STORAGE_DOWNLOAD_URL_TTL),
      };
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
