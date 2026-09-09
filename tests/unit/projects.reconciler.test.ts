import { describe, expect, it, vi } from 'vitest';
import { createProjectsReconciler } from '../../src/modules/projects/projects.reconciler.js';
import type { ProjectsRepository } from '../../src/modules/projects/projects.repository.js';
import type { ProjectObjectStore } from '../../src/modules/projects/projects.storage.js';

describe('projects.reconciler', () => {
  it('expires abandoned uploads and finalizes durable deletion intents', async () => {
    const repo = {
      expiredPendingVersions: vi.fn(async () => [{ id: 'pending_1' }]),
      expireVersion: vi.fn(async () => ({ count: 1 })),
      deletionCandidates: vi.fn(async () => [{
        id: 'version_1',
        projectId: 'project_1',
        objectKey: 'projects/user_1/project_1/v1.qgz',
        uploadState: 'COMMITTED',
        sizeBytes: 42n,
        project: { ownerId: 'user_1', deletionRequestedAt: new Date() },
      }]),
      finalizeVersionDeletion: vi.fn(async () => true),
    };
    const storage = { deleteObject: vi.fn(async () => undefined) };
    const reconcile = createProjectsReconciler({
      repo: repo as unknown as ProjectsRepository,
      storage: storage as unknown as ProjectObjectStore,
    });

    await reconcile();

    expect(repo.expireVersion).toHaveBeenCalledWith('pending_1');
    expect(storage.deleteObject).toHaveBeenCalledWith('projects/user_1/project_1/v1.qgz');
    expect(repo.finalizeVersionDeletion).toHaveBeenCalledWith({
      versionId: 'version_1',
      projectId: 'project_1',
      ownerId: 'user_1',
      committedBytes: 42n,
    });
  });

  it('leaves the tombstone durable when object deletion fails', async () => {
    const repo = {
      expiredPendingVersions: vi.fn(async () => []),
      expireVersion: vi.fn(),
      deletionCandidates: vi.fn(async () => [{
        id: 'version_1',
        projectId: 'project_1',
        objectKey: 'projects/user_1/project_1/v1.qgz',
        uploadState: 'COMMITTED',
        sizeBytes: 42n,
        project: { ownerId: 'user_1', deletionRequestedAt: null },
      }]),
      finalizeVersionDeletion: vi.fn(),
    };
    const storage = { deleteObject: vi.fn(async () => { throw new Error('temporary GCS failure'); }) };
    const reconcile = createProjectsReconciler({
      repo: repo as unknown as ProjectsRepository,
      storage: storage as unknown as ProjectObjectStore,
    });

    await expect(reconcile()).rejects.toThrow('temporary GCS failure');
    expect(repo.finalizeVersionDeletion).not.toHaveBeenCalled();
  });
});
