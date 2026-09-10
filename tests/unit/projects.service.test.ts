import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createProjectsService } from '../../src/modules/projects/projects.service.js';
import type { ProjectsRepository } from '../../src/modules/projects/projects.repository.js';
import type { AppConfig } from '../../src/core/config.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';
import type { WorkspaceAuthorizer } from '../../src/modules/workspaces/workspaces.authorizer.js';

const USER: UserContext = {
  id: 'user_1',
  email: 'u@example.com',
  tier: 'PRO',
  status: 'ACTIVE',
  role: 'USER',
};
const CONTENT = Buffer.from('synthetic qgz');
const HASH = `sha256:${createHash('sha256').update(CONTENT).digest('hex')}`;

function makeDeps(opts?: { quotaMiB?: number; quotaExceeded?: boolean }) {
  const state = {
    project: {
      id: 'proj_1',
      name: 'City plan',
      workspaceId: null as string | null,
      fingerprint: null as string | null,
      currentVersionId: null as string | null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    versions: [] as Array<Record<string, unknown>>,
    objects: new Map<string, Buffer>(),
  };
  const currentVersion = () => state.versions.find((item) => item.id === state.project.currentVersionId) ?? null;
  const repo = {
    createProject: vi.fn(async (input: { name: string; workspaceId?: string }) => ({
      ...state.project,
      name: input.name,
      workspaceId: input.workspaceId ?? null,
      currentVersion: null,
    })),
    listProjects: vi.fn(async () => [{ ...state.project, currentVersion: currentVersion() }]),
    findOwnedProject: vi.fn(async (_ownerId: string, id: string) => (
      id === state.project.id ? { ...state.project, currentVersion: currentVersion() } : null
    )),
    findAccountByUserId: vi.fn(async () => ({ id: 'acct_1', tier: 'PRO', storageUsedBytes: 0n })),
    findPlan: vi.fn(async () => ({ storageQuotaMiB: opts?.quotaMiB ?? 5_120, maxVersionsRetained: 5 })),
    reservePendingVersion: vi.fn(async (input: {
      projectId: string;
      sizeBytes: number;
      contentHash: string;
      mode: string;
    }) => {
      if (opts?.quotaExceeded) return { status: 'quota_exceeded' as const };
      const version = state.versions.length + 1;
      const row = {
        id: `ver_${version}`,
        projectId: input.projectId,
        version,
        objectKey: `projects/${USER.id}/${input.projectId}/v${version}.qgz`,
        sizeBytes: BigInt(input.sizeBytes),
        contentHash: input.contentHash,
        mode: input.mode,
        uploadState: 'PENDING',
        committedAt: null,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      };
      state.versions.push(row);
      return { status: 'created' as const, version: row };
    }),
    findVersion: vi.fn(async (_projectId: string, id: string) => state.versions.find((item) => item.id === id) ?? null),
    commitVersion: vi.fn(async ({ versionId }: { versionId: string }) => {
      const version = state.versions.find((item) => item.id === versionId)!;
      version.uploadState = 'COMMITTED';
      version.committedAt = new Date('2026-01-03T00:00:00.000Z');
      state.project.currentVersionId = versionId;
      return { status: 'committed' as const, version };
    }),
    markRetentionCandidates: vi.fn(async () => undefined),
    listVersions: vi.fn(async () => state.versions),
    requestProjectDeletion: vi.fn(async () => true),
  };
  const storage = {
    signUpload: vi.fn(async ({ key }: { key: string }) => ({
      url: `https://fake/${key}`,
      method: 'PUT' as const,
      headers: { 'content-type': 'application/octet-stream' },
      expiresAt: '2026-01-02T00:15:00.000Z',
    })),
    signDownload: vi.fn(async ({ key }: { key: string }) => ({
      url: `https://fake/${key}?download=1`,
      expiresAt: '2026-01-02T01:00:00.000Z',
    })),
    inspectObject: vi.fn(async (key: string) => {
      const content = state.objects.get(key);
      if (!content) return { exists: false, sizeBytes: 0 };
      return {
        exists: true,
        sizeBytes: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
      };
    }),
    deleteObject: vi.fn(async (key: string) => { state.objects.delete(key); }),
  };
  const authorizeWorkspace = vi.fn(async () => ({ workspace: {}, role: 'owner' as const }));
  const config = {
    PROJECT_UPLOAD_URL_TTL: 900,
    PROJECT_DOWNLOAD_URL_TTL: 3600,
    PROJECT_MAX_LIGHT_BYTES: 268435456,
  } as unknown as AppConfig;
  const service = createProjectsService({
    repo: repo as unknown as ProjectsRepository,
    storage,
    config,
    authorizeWorkspace: authorizeWorkspace as unknown as WorkspaceAuthorizer,
  });
  return { service, state, storage, repo, authorizeWorkspace };
}

const rejectsWith = (code: string, statusCode: number) => (error: unknown) =>
  isAppError(error) && error.code === code && error.statusCode === statusCode;

describe('projects.service', () => {
  it('reserves a LIGHT version and signs its immutable object key', async () => {
    const { service, storage } = makeDeps();
    const result = await service.createVersion(USER, 'proj_1', { sizeBytes: CONTENT.length, contentHash: HASH });
    expect(result.version).toMatchObject({ version: 1, mode: 'LIGHT', uploadState: 'PENDING' });
    expect(storage.signUpload).toHaveBeenCalledWith(expect.objectContaining({
      key: 'projects/user_1/proj_1/v1.qgz',
      maxBytes: CONTENT.length,
    }));
  });

  it('authorizes a linked workspace for write access', async () => {
    const { service, authorizeWorkspace } = makeDeps();
    await service.create(USER, { name: 'Plan', workspaceId: 'ws_1' });
    expect(authorizeWorkspace).toHaveBeenCalledWith(USER, 'ws_1', 'write');
  });

  it('rejects HEAVY, oversized and geometry-bearing saves', async () => {
    const { service } = makeDeps();
    await expect(service.createVersion(USER, 'proj_1', {
      sizeBytes: CONTENT.length, contentHash: HASH, mode: 'HEAVY',
    })).rejects.toSatisfy(rejectsWith('heavy_save_unavailable', 400));
    await expect(service.createVersion(USER, 'proj_1', {
      sizeBytes: 268435457, contentHash: HASH,
    })).rejects.toSatisfy(rejectsWith('project_too_large', 400));
    await expect(service.createVersion(USER, 'proj_1', {
      sizeBytes: CONTENT.length,
      contentHash: HASH,
      bundledLayers: [{ name: 'roads', coordinates: [1, 2] }],
    })).rejects.toSatisfy(rejectsWith('layer_content_forbidden', 400));
  });

  it('enforces plan availability and atomic quota rejection', async () => {
    const disabled = makeDeps({ quotaMiB: 0 });
    await expect(disabled.service.createVersion(USER, 'proj_1', {
      sizeBytes: CONTENT.length, contentHash: HASH,
    })).rejects.toSatisfy(rejectsWith('cloud_save_not_available', 403));
    const full = makeDeps({ quotaExceeded: true });
    await expect(full.service.createVersion(USER, 'proj_1', {
      sizeBytes: CONTENT.length, contentHash: HASH,
    })).rejects.toSatisfy(rejectsWith('storage_quota_exceeded', 402));
  });

  it('requires an uploaded object with exact size and SHA-256', async () => {
    const { service, state } = makeDeps();
    const created = await service.createVersion(USER, 'proj_1', { sizeBytes: CONTENT.length, contentHash: HASH });
    await expect(service.completeVersion(USER, 'proj_1', created.version.id))
      .rejects.toSatisfy(rejectsWith('upload_not_found', 400));

    const key = 'projects/user_1/proj_1/v1.qgz';
    state.objects.set(key, Buffer.from('wrong length'));
    await expect(service.completeVersion(USER, 'proj_1', created.version.id))
      .rejects.toSatisfy(rejectsWith('upload_size_mismatch', 400));

    state.objects.set(key, Buffer.alloc(CONTENT.length, 1));
    await expect(service.completeVersion(USER, 'proj_1', created.version.id))
      .rejects.toSatisfy(rejectsWith('upload_hash_mismatch', 400));
  });

  it('commits valid bytes and short-circuits an already committed version', async () => {
    const { service, state, storage, repo } = makeDeps();
    const created = await service.createVersion(USER, 'proj_1', { sizeBytes: CONTENT.length, contentHash: HASH });
    state.objects.set('projects/user_1/proj_1/v1.qgz', CONTENT);
    const completed = await service.completeVersion(USER, 'proj_1', created.version.id);
    expect(completed.version.uploadState).toBe('COMMITTED');
    storage.inspectObject.mockClear();
    await service.completeVersion(USER, 'proj_1', created.version.id);
    expect(storage.inspectObject).not.toHaveBeenCalled();
    expect(repo.commitVersion).toHaveBeenCalledTimes(1);
  });

  it('persists project deletion intent instead of deleting storage inline', async () => {
    const { service, repo, storage } = makeDeps();
    await expect(service.remove(USER, 'proj_1')).resolves.toEqual({ success: true });
    expect(repo.requestProjectDeletion).toHaveBeenCalledWith(USER.id, 'proj_1');
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });
});
