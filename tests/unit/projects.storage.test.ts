import { describe, expect, it } from 'vitest';
import { createLocalProjectObjectStore } from '../../src/modules/projects/projects.storage.js';
import type { AppConfig } from '../../src/core/config.js';

describe('projects.storage local-test', () => {
  it('records the declared size at sign time so commit can verify without a PUT', async () => {
    const storage = createLocalProjectObjectStore({
      PROJECT_UPLOAD_URL_TTL: 900,
      PROJECT_DOWNLOAD_URL_TTL: 3600,
    } as AppConfig);
    const signed = await storage.signUpload({ key: 'projects/u/p/v1.qgz', contentType: 'application/octet-stream', maxBytes: 128 });
    expect(signed.method).toBe('PUT');
    expect(signed.headers['x-goog-content-length-range']).toBe('0,128');
    await expect(storage.headObject('projects/u/p/v1.qgz')).resolves.toEqual({ exists: true, sizeBytes: 128 });
    await storage.deleteObject('projects/u/p/v1.qgz');
    await expect(storage.headObject('projects/u/p/v1.qgz')).resolves.toEqual({ exists: false, sizeBytes: 0 });
  });
});
