import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/core/config.js';

const mocks = vi.hoisted(() => ({
  getSignedUrl: vi.fn(),
  getMetadata: vi.fn(),
  createReadStream: vi.fn(),
  deleteFile: vi.fn(),
  file: vi.fn(),
  bucket: vi.fn(),
}));

vi.mock('@google-cloud/storage', () => ({
  Storage: vi.fn(function StorageMock() {
    return { bucket: mocks.bucket };
  }),
}));

import { createGcsProjectObjectStore } from '../../src/modules/projects/projects.storage.js';

const config = {
  GCP_PROJECT_ID: 'test-project',
  DATAHUB_GCS_BUCKET: 'test-bucket',
  PROJECT_UPLOAD_URL_TTL: 900,
  PROJECT_DOWNLOAD_URL_TTL: 3600,
} as AppConfig;

describe('projects.storage GCS', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bucket.mockReturnValue({ file: mocks.file });
    mocks.file.mockReturnValue({
      getSignedUrl: mocks.getSignedUrl,
      getMetadata: mocks.getMetadata,
      createReadStream: mocks.createReadStream,
      delete: mocks.deleteFile,
    });
  });

  it('signs a create-only PUT without a fake length-range guarantee', async () => {
    mocks.getSignedUrl.mockResolvedValue(['https://storage.example.test/upload']);
    const storage = createGcsProjectObjectStore(config);
    const result = await storage.signUpload({
      key: 'projects/u/p/v1.qgz',
      contentType: 'application/octet-stream',
      maxBytes: 1024,
    });
    expect(result.headers).toEqual({ 'content-type': 'application/octet-stream' });
    expect(mocks.getSignedUrl).toHaveBeenCalledWith(expect.objectContaining({
      version: 'v4',
      action: 'write',
      queryParams: { ifGenerationMatch: '0' },
    }));
  });

  it('streams the object and returns authoritative size and SHA-256', async () => {
    const content = Buffer.from('synthetic gcs project');
    mocks.getMetadata.mockResolvedValue([{ size: String(content.length) }]);
    mocks.createReadStream.mockReturnValue(Readable.from(content));
    const storage = createGcsProjectObjectStore(config);
    await expect(storage.inspectObject('projects/u/p/v1.qgz', 1024)).resolves.toEqual({
      exists: true,
      sizeBytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
  });
});
