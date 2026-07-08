import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createProjectsService } from '../../src/modules/projects/projects.service.js';
import type { ProjectsRepository } from '../../src/modules/projects/projects.repository.js';
import type { AppConfig } from '../../src/core/config.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const USER: UserContext = { id: 'user_1', email: 'u@example.com', tier: 'PRO', status: 'ACTIVE' };

function makeFakeStorage() {
  const objects = new Map<string, number>();
  return {
    objects,
    signUpload: vi.fn(async ({ key, contentType, maxBytes }: { key: string; contentType: string; maxBytes: number }) => {
      objects.set(key, maxBytes);
      return { url: `https://fake/${key}`, method: 'PUT' as const, headers: { 'content-type': contentType }, expiresAt: '2026-01-02T00:15:00.000Z' };
    }),
    signDownload: vi.fn(async ({ key }: { key: string }) => ({ url: `https://fake/${key}?dl`, expiresAt: '2026-01-02T01:00:00.000Z' })),
    headObject: vi.fn(async (key: string) => (objects.has(key) ? { exists: true, sizeBytes: objects.get(key)! } : { exists: false, sizeBytes: 0 })),
    deleteObject: vi.fn(async (key: string) => { objects.delete(key); }),
  };
}

function makeDeps(opts?: { tier?: UserContext['tier']; quotaMiB?: number; maxVersions?: number; usedBytes?: number }) {
  const state = {
    account: { id: 'acct_1', tier: opts?.tier ?? 'PRO', storageUsedBytes: BigInt(opts?.usedBytes ?? 0) },
    plan: { storageQuotaMiB: opts?.quotaMiB ?? 5_120, maxVersionsRetained: opts?.maxVersions ?? 5 },
    project: {
      id: 'proj_1', name: 'City plan', workspaceId: null as string | null, fingerprint: null as string | null,
      currentVersionId: null as string | null, createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    versions: [] as Array<Record<string, unknown>>,
    seq: 0,
  };
  const currentVersion = () => state.versions.find((v) => v.id === state.project.currentVersionId) ?? null;
  const repo = {
    createProject: async (input: { name: string }) => ({ ...state.project, name: input.name, currentVersion: null }),
    listProjects: async () => [{ ...state.project, currentVersion: currentVersion() }],
    findOwnedProject: async (_ownerId: string, id: string) => (id === state.project.id ? { ...state.project, currentVersion: currentVersion() } : null),
    findAccountByUserId: async () => state.account,
    findPlan: async () => state.plan,
    nextVersionNumber: async () => state.versions.length + 1,
    createPendingVersion: async (input: { sizeBytes: number; version: number; objectKey: string; contentHash: string; mode: string }) => {
      const row = {
        id: `ver_${++state.seq}`, projectId: state.project.id, version: input.version, objectKey: input.objectKey,
        sizeBytes: BigInt(input.sizeBytes), contentHash: input.contentHash, mode: input.mode, uploadState: 'PENDING',
        committedAt: null, createdAt: new Date('2026-01-02T00:00:00.000Z'),
      };
      state.versions.push(row);
      return row;
    },
    findVersion: async (_projectId: string, versionId: string) => state.versions.find((v) => v.id === versionId) ?? null,
    commitVersion: async ({ versionId, sizeBytes }: { versionId: string; sizeBytes: number }) => {
      const v = state.versions.find((x) => x.id === versionId)!;
      v.uploadState = 'COMMITTED'; v.committedAt = new Date('2026-01-03T00:00:00.000Z'); v.sizeBytes = BigInt(sizeBytes);
      state.project.currentVersionId = versionId;
      state.account.storageUsedBytes += BigInt(sizeBytes);
      return v;
    },
    listVersions: async () => [...state.versions].sort((a, b) => (b.version as number) - (a.version as number)),
    listCommittedVersionsDesc: async () => state.versions.filter((v) => v.uploadState === 'COMMITTED').sort((a, b) => (b.version as number) - (a.version as number)),
    deleteVersion: async (id: string) => { state.versions = state.versions.filter((v) => v.id !== id); },
    decrementAccountStorage: async (_userId: string, bytes: number) => { state.account.storageUsedBytes -= BigInt(bytes); return null; },
    deleteProject: async () => ({ count: 1 }),
  };
  const config = { STORAGE_UPLOAD_URL_TTL: 900, STORAGE_DOWNLOAD_URL_TTL: 3600 } as unknown as AppConfig;
  const storage = makeFakeStorage();
  const service = createProjectsService({ repo: repo as unknown as ProjectsRepository, storage, config });
  return { service, state, storage };
}

const rejectsWith = (code: string, statusCode: number) => (e: unknown) => isAppError(e) && e.code === code && e.statusCode === statusCode;

describe('projects.service', () => {
  it('issues a presigned upload for a LIGHT save and keys the object by owner/project/version', async () => {
    const { service, storage } = makeDeps();
    const res = await service.createVersion(USER, 'proj_1', { sizeBytes: 2048, contentHash: 'sha256:abcd1234' });
    expect(res.version).toMatchObject({ version: 1, sizeBytes: 2048, mode: 'LIGHT', uploadState: 'PENDING' });
    expect(res.upload.method).toBe('PUT');
    expect(storage.signUpload).toHaveBeenCalledWith(expect.objectContaining({ key: 'projects/user_1/proj_1/v1.qgz', maxBytes: 2048 }));
  });

  it('rejects HEAVY saves until the later phase', async () => {
    const { service } = makeDeps();
    await expect(service.createVersion(USER, 'proj_1', { sizeBytes: 10, contentHash: 'h1234567', mode: 'HEAVY' }))
      .rejects.toSatisfy(rejectsWith('heavy_save_unavailable', 400));
  });

  it('rejects layer cards carrying geometry (metadata-only guard)', async () => {
    const { service } = makeDeps();
    await expect(service.createVersion(USER, 'proj_1', {
      sizeBytes: 10, contentHash: 'h1234567', bundledLayers: [{ name: 'roads', geometry: 'LINESTRING(...)' }],
    })).rejects.toSatisfy(rejectsWith('layer_content_forbidden', 400));
  });

  it('forbids cloud save when the plan grants no quota (FREE)', async () => {
    const { service } = makeDeps({ tier: 'FREE', quotaMiB: 0 });
    await expect(service.createVersion(USER, 'proj_1', { sizeBytes: 10, contentHash: 'h1234567' }))
      .rejects.toSatisfy(rejectsWith('cloud_save_not_available', 403));
  });

  it('returns 402 when the save would exceed the remaining quota', async () => {
    const { service } = makeDeps({ quotaMiB: 1, usedBytes: 1024 * 1024 }); // full 1 MiB already used
    await expect(service.createVersion(USER, 'proj_1', { sizeBytes: 1, contentHash: 'h1234567' }))
      .rejects.toSatisfy(rejectsWith('storage_quota_exceeded', 402));
  });

  it('commits after upload, points the project at the version, and bumps the account total', async () => {
    const { service, state } = makeDeps();
    const created = await service.createVersion(USER, 'proj_1', { sizeBytes: 4096, contentHash: 'sha256:beef' });
    const done = await service.completeVersion(USER, 'proj_1', created.version.id);
    expect(done.version.uploadState).toBe('COMMITTED');
    expect(done.project.currentVersion?.id).toBe(created.version.id);
    expect(Number(state.account.storageUsedBytes)).toBe(4096);
  });

  it('is idempotent when completing an already-committed version', async () => {
    const { service, storage } = makeDeps();
    const created = await service.createVersion(USER, 'proj_1', { sizeBytes: 100, contentHash: 'h1234567' });
    await service.completeVersion(USER, 'proj_1', created.version.id);
    storage.headObject.mockClear();
    const again = await service.completeVersion(USER, 'proj_1', created.version.id);
    expect(again.version.uploadState).toBe('COMMITTED');
    expect(storage.headObject).not.toHaveBeenCalled(); // short-circuits before re-verifying
  });

  it('rejects a commit when the object was never uploaded', async () => {
    const { service, storage } = makeDeps();
    const created = await service.createVersion(USER, 'proj_1', { sizeBytes: 100, contentHash: 'h1234567' });
    storage.objects.clear(); // simulate: client never PUT the bytes
    await expect(service.completeVersion(USER, 'proj_1', created.version.id))
      .rejects.toSatisfy(rejectsWith('upload_not_found', 400));
  });

  it('prunes versions beyond the tier retention limit and reclaims their bytes', async () => {
    const { service, state, storage } = makeDeps({ maxVersions: 2 });
    for (let i = 0; i < 3; i++) {
      const c = await service.createVersion(USER, 'proj_1', { sizeBytes: 1000, contentHash: `h000000${i}` });
      await service.completeVersion(USER, 'proj_1', c.version.id);
    }
    const versions = await service.listVersions(USER, 'proj_1');
    expect(versions.items).toHaveLength(2); // oldest pruned
    expect(Number(state.account.storageUsedBytes)).toBe(2000); // reclaimed the pruned 1000
    expect(storage.deleteObject).toHaveBeenCalledWith('projects/user_1/proj_1/v1.qgz');
  });
});
