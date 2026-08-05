import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/core/config.js';
import { createLocalArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('local Data Hub artifact storage', () => {
  it('writes, reads, and signs an artifact without exposing its filesystem path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-datahub-'));
    roots.push(root);
    const storage = createLocalArtifactStorage({
      DATAHUB_LOCAL_STORAGE_PATH: root,
      DATAHUB_PUBLIC_BASE_URL: 'http://localhost:3001',
      TASK_HANDLER_SECRET: 'test-task-secret-long-enough',
    } as AppConfig);
    await storage.put('jobs/a.geojson', Buffer.from('{"type":"FeatureCollection","features":[]}'), 'application/geo+json');
    expect((await storage.read('jobs/a.geojson')).toString()).toContain('FeatureCollection');

    const url = new URL(await storage.signedUrl('jobs/a.geojson', new Date(Date.now() + 60_000)));
    expect(url.pathname).toBe('/v1/datahub/artifacts/download');
    expect(url.toString()).not.toContain(root);
    expect(storage.verifyLocalToken?.(
      url.searchParams.get('path')!,
      Number(url.searchParams.get('expires')),
      url.searchParams.get('token')!,
    )).toBe(true);
    expect(storage.verifyLocalToken?.('jobs/other.geojson', Number(url.searchParams.get('expires')), url.searchParams.get('token')!))
      .toBe(false);
  });

  it('rejects path traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-datahub-'));
    roots.push(root);
    const storage = createLocalArtifactStorage({
      DATAHUB_LOCAL_STORAGE_PATH: root,
      DATAHUB_PUBLIC_BASE_URL: 'http://localhost:3001',
      TASK_HANDLER_SECRET: 'test-task-secret-long-enough',
    } as AppConfig);
    await expect(storage.put('../escape.geojson', Buffer.from('{}'), 'application/geo+json')).rejects.toMatchObject({
      code: 'invalid_artifact_path',
    });
  });
});
