import type { ProjectsRepository } from './projects.repository.js';
import type { ProjectObjectStore } from './projects.storage.js';

export function createProjectsReconciler(deps: {
  repo: Pick<
    ProjectsRepository,
    'expiredPendingVersions' | 'expireVersion' | 'deletionCandidates' | 'finalizeVersionDeletion'
  >;
  storage: Pick<ProjectObjectStore, 'deleteObject'>;
}) {
  return async () => {
    for (const version of await deps.repo.expiredPendingVersions()) {
      await deps.repo.expireVersion(version.id);
    }
    for (const version of await deps.repo.deletionCandidates()) {
      await deps.storage.deleteObject(version.objectKey);
      await deps.repo.finalizeVersionDeletion({
        versionId: version.id,
        projectId: version.projectId,
        ownerId: version.project.ownerId,
        committedBytes: version.uploadState === 'COMMITTED' ? version.sizeBytes : 0n,
      });
    }
  };
}

export type ProjectsReconciler = ReturnType<typeof createProjectsReconciler>;
