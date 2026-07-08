import { badRequest, forbidden, notFound, paymentRequired } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { AppConfig } from '../../core/config.js';
import type { UserContext } from '../auth/auth.types.js';
import type { StorageProvider } from '../storage/storage.provider.js';
import type { ProjectsRepository } from './projects.repository.js';

const OBJECT_CONTENT_TYPE = 'application/octet-stream';
const MIB = 1024 * 1024;
const FORBIDDEN_LAYER_KEYS = new Set(['geometry', 'coordinates', 'features', 'wkt', 'geojson']);

type VersionRow = {
  id: string;
  version: number;
  sizeBytes: bigint;
  contentHash: string;
  mode: 'LIGHT' | 'HEAVY';
  uploadState: 'PENDING' | 'COMMITTED' | 'EXPIRED';
  objectKey: string;
  committedAt: Date | null;
  createdAt: Date;
};

type ProjectRow = {
  id: string;
  name: string;
  workspaceId: string | null;
  fingerprint: string | null;
  currentVersion: VersionRow | null;
  createdAt: Date;
  updatedAt: Date;
};

function toVersionSummary(row: VersionRow) {
  return {
    id: row.id,
    version: row.version,
    sizeBytes: Number(row.sizeBytes),
    contentHash: row.contentHash,
    mode: row.mode,
    uploadState: row.uploadState,
    createdAt: row.createdAt.toISOString(),
    committedAt: row.committedAt ? row.committedAt.toISOString() : null,
  };
}

function toProject(row: ProjectRow) {
  return {
    id: row.id,
    name: row.name,
    workspaceId: row.workspaceId,
    fingerprint: row.fingerprint,
    currentVersion: row.currentVersion ? toVersionSummary(row.currentVersion) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function hasForbiddenLayerContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenLayerContent);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_LAYER_KEYS.has(key) || hasForbiddenLayerContent(child));
}

export interface CreateVersionInput {
  sizeBytes: number;
  contentHash: string;
  mode?: 'LIGHT' | 'HEAVY';
  bundledLayers?: Array<Record<string, unknown>>;
}

export function createProjectsService(deps: {
  repo: ProjectsRepository;
  storage: StorageProvider;
  config: AppConfig;
}) {
  const { repo, storage, config } = deps;

  async function requireOwnedProject(user: UserContext, id: string): Promise<ProjectRow> {
    const project = await repo.findOwnedProject(user.id, id);
    if (!project) throw notFound('Project not found', 'project_not_found');
    return project as ProjectRow;
  }

  async function requirePlan(userId: string) {
    const account = await repo.findAccountByUserId(userId);
    if (!account) throw forbidden('Account not provisioned', 'account_missing');
    const plan = await repo.findPlan(account.tier);
    if (!plan) throw new Error(`Plan not configured for tier ${account.tier}`);
    return { account, plan };
  }

  async function pruneRetention(projectId: string, userId: string, keep: number): Promise<void> {
    if (keep <= 0) return; // 0 = unlimited retention
    const committed = await repo.listCommittedVersionsDesc(projectId);
    const stale = committed.slice(keep) as VersionRow[];
    let reclaimed = 0;
    for (const version of stale) {
      await storage.deleteObject(version.objectKey);
      await repo.deleteVersion(version.id);
      reclaimed += Number(version.sizeBytes);
    }
    await repo.decrementAccountStorage(userId, reclaimed);
  }

  return {
    async create(user: UserContext, input: { name: string; workspaceId?: string; fingerprint?: string }) {
      const project = await repo.createProject({
        ownerId: user.id,
        workspaceId: input.workspaceId,
        name: input.name,
        fingerprint: input.fingerprint,
      });
      return toProject(project as ProjectRow);
    },

    async list(user: UserContext) {
      const rows = await repo.listProjects(user.id);
      return { items: (rows as ProjectRow[]).map(toProject) };
    },

    async get(user: UserContext, id: string) {
      return toProject(await requireOwnedProject(user, id));
    },

    async createVersion(user: UserContext, id: string, input: CreateVersionInput) {
      const project = await requireOwnedProject(user, id);
      const mode = input.mode ?? 'LIGHT';
      if (mode === 'HEAVY') {
        throw badRequest('Heavy (bundled-data) saves are not available yet', 'heavy_save_unavailable');
      }
      if (input.bundledLayers && input.bundledLayers.some(hasForbiddenLayerContent)) {
        throw badRequest('Layer cards must be metadata-only', 'layer_content_forbidden');
      }

      const { account, plan } = await requirePlan(user.id);
      const quotaBytes = plan.storageQuotaMiB * MIB;
      if (quotaBytes <= 0) {
        throw forbidden('Cloud project save is not available on your plan', 'cloud_save_not_available');
      }
      if (Number(account.storageUsedBytes) + input.sizeBytes > quotaBytes) {
        throw paymentRequired('Storage quota exceeded', 'storage_quota_exceeded');
      }

      const version = await repo.nextVersionNumber(project.id);
      const objectKey = `projects/${user.id}/${project.id}/v${version}.qgz`;
      const expiresAt = new Date(Date.now() + config.STORAGE_UPLOAD_URL_TTL * 1000);
      const row = (await repo.createPendingVersion({
        projectId: project.id,
        version,
        objectKey,
        sizeBytes: input.sizeBytes,
        contentHash: input.contentHash,
        mode,
        bundledLayers: input.bundledLayers ? toJsonValue(input.bundledLayers) : undefined,
        savedById: user.id,
        expiresAt,
      })) as VersionRow;

      const upload = await storage.signUpload({ key: objectKey, contentType: OBJECT_CONTENT_TYPE, maxBytes: input.sizeBytes });
      return { version: toVersionSummary(row), upload };
    },

    async completeVersion(user: UserContext, id: string, versionId: string) {
      const project = await requireOwnedProject(user, id);
      const version = (await repo.findVersion(project.id, versionId)) as VersionRow | null;
      if (!version) throw notFound('Project version not found', 'version_not_found');

      if (version.uploadState === 'COMMITTED') {
        return { project: toProject(await requireOwnedProject(user, id)), version: toVersionSummary(version) };
      }

      const head = await storage.headObject(version.objectKey);
      if (!head.exists) {
        throw badRequest('No uploaded object found for this version', 'upload_not_found');
      }

      const committed = (await repo.commitVersion({
        projectId: project.id,
        versionId,
        ownerUserId: user.id,
        sizeBytes: head.sizeBytes,
      })) as VersionRow;

      const { plan } = await requirePlan(user.id);
      await pruneRetention(project.id, user.id, plan.maxVersionsRetained);

      return { project: toProject(await requireOwnedProject(user, id)), version: toVersionSummary(committed) };
    },

    async listVersions(user: UserContext, id: string) {
      const project = await requireOwnedProject(user, id);
      const rows = (await repo.listVersions(project.id)) as VersionRow[];
      return { items: rows.map(toVersionSummary) };
    },

    async downloadCurrent(user: UserContext, id: string) {
      const project = await requireOwnedProject(user, id);
      if (!project.currentVersion) throw notFound('Project has no committed version', 'no_current_version');
      const signed = await storage.signDownload({ key: project.currentVersion.objectKey });
      return { url: signed.url, expiresAt: signed.expiresAt, version: project.currentVersion.version };
    },

    async downloadVersion(user: UserContext, id: string, versionId: string) {
      const project = await requireOwnedProject(user, id);
      const version = (await repo.findVersion(project.id, versionId)) as VersionRow | null;
      if (!version || version.uploadState !== 'COMMITTED') {
        throw notFound('Committed project version not found', 'version_not_found');
      }
      const signed = await storage.signDownload({ key: version.objectKey });
      return { url: signed.url, expiresAt: signed.expiresAt, version: version.version };
    },

    async remove(user: UserContext, id: string) {
      const project = await requireOwnedProject(user, id);
      const versions = (await repo.listVersions(project.id)) as VersionRow[];
      let reclaimed = 0;
      for (const version of versions) {
        await storage.deleteObject(version.objectKey);
        if (version.uploadState === 'COMMITTED') reclaimed += Number(version.sizeBytes);
      }
      await repo.deleteProject(user.id, id);
      await repo.decrementAccountStorage(user.id, reclaimed);
      return { success: true };
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
