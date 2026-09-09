import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createLocalProjectObjectStore } from '../../src/modules/projects/projects.storage.js';
import type { AppConfig } from '../../src/core/config.js';

const config = {
  PROJECT_UPLOAD_URL_TTL: 900,
  PROJECT_DOWNLOAD_URL_TTL: 3600,
} as AppConfig;

describe('projects.storage local-test', () => {
  it('does not create an object until the client upload is represented explicitly', async () => {
    const storage = createLocalProjectObjectStore(config);
    const key = 'projects/u/p/v1.qgz';
    const signed = await storage.signUpload({ key, contentType: 'application/octet-stream', maxBytes: 128 });
    expect(signed).toMatchObject({
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
    });
    await expect(storage.inspectObject(key, 128)).resolves.toEqual({ exists: false, sizeBytes: 0 });

    const content = Buffer.from('synthetic project');
    await storage.putForTest(key, content);
    await expect(storage.inspectObject(key, 128)).resolves.toEqual({
      exists: true,
      sizeBytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
  });

  it('enforces immutable object keys and bounded inspection', async () => {
    const storage = createLocalProjectObjectStore(config);
    const key = 'projects/u/p/v1.qgz';
    await storage.putForTest(key, Buffer.alloc(16));
    await expect(storage.putForTest(key, Buffer.alloc(16))).rejects.toThrow('Object already exists');
    await expect(storage.inspectObject(key, 8)).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.code === 'object_too_large' && error.statusCode === 413,
    );
    await storage.deleteObject(key);
    await expect(storage.inspectObject(key, 16)).resolves.toEqual({ exists: false, sizeBytes: 0 });
  });
});
