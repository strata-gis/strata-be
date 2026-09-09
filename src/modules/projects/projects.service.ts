import { badRequest, conflict, forbidden, notFound, paymentRequired } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { AppConfig } from '../../core/config.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import type { ProjectObjectStore } from './projects.storage.js';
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
  storage: ProjectObjectStore;
  config: AppConfig;
  authorizeWorkspace: WorkspaceAuthorizer;
}) {
  const { repo, storage, config, authorizeWorkspace } = deps;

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
    return { account, plan, quotaBytes: BigInt(plan.storageQuotaMiB) * BigInt(MIB) };
  }

  return {
    async create(user: UserContext, input: { name: string; workspaceId?: string; fingerprint?: string }) {
      if (input.workspaceId) await authorizeWorkspace(user, input.workspaceId, 'write');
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
      if (input.sizeBytes > config.PROJECT_MAX_LIGHT_BYTES) {
        throw badRequest('Project file exceeds the LIGHT save limit', 'project_too_large');
      }
      if (input.bundledLayers?.some(hasForbiddenLayerContent)) {
        throw badRequest('Layer cards must be metadata-only', 'layer_content_forbidden');
      }

      const { plan, quotaBytes } = await requirePlan(user.id);
      if (plan.storageQuotaMiB <= 0) {
        throw forbidden('Cloud project save is not available on your plan', 'cloud_save_not_available');
      }
      const expiresAt = new Date(Date.now() + config.PROJECT_UPLOAD_URL_TTL * 1000);
      const reserved = await repo.reservePendingVersion({
        ownerId: user.id,
        projectId: project.id,
        quotaBytes,
        sizeBytes: input.sizeBytes,
        contentHash: input.contentHash,
        mode,
        bundledLayers: input.bundledLayers ? toJsonValue(input.bundledLayers) : undefined,
        expiresAt,
      });
      if (reserved.status === 'quota_exceeded') {
        throw paymentRequired('Storage quota exceeded', 'storage_quota_exceeded');
      }
      if (reserved.status === 'not_found') throw notFound('Project not found', 'project_not_found');

      const row = reserved.version as VersionRow;
      const upload = await storage.signUpload({
        key: row.objectKey,
        contentType: OBJECT_CONTENT_TYPE,
        maxBytes: input.sizeBytes,
      });
      return { version: toVersionSummary(row), upload };
    },

    async completeVersion(user: UserContext, id: string, versionId: string) {
      const project = await requireOwnedProject(user, id);
      const version = (await repo.findVersion(project.id, versionId)) as VersionRow | null;
      if (!version) throw notFound('Project version not found', 'version_not_found');
      if (version.uploadState === 'COMMITTED') {
        return { project: toProject(project), version: toVersionSummary(version) };
      }
      if (version.uploadState !== 'PENDING') {
        throw conflict('Project version is no longer uploadable', 'version_not_pending');
      }

      const inspected = await storage.inspectObject(version.objectKey, config.PROJECT_MAX_LIGHT_BYTES);
      if (!inspected.exists) throw badRequest('No uploaded object found for this version', 'upload_not_found');
      if (inspected.sizeBytes !== Number(version.sizeBytes)) {
        throw badRequest('Uploaded object size does not match the reservation', 'upload_size_mismatch');
      }
      if (inspected.sha256 !== version.contentHash.slice('sha256:'.length)) {
        throw badRequest('Uploaded object hash does not match the reservation', 'upload_hash_mismatch');
      }

      const { plan, quotaBytes } = await requirePlan(user.id);
      const result = await repo.commitVersion({
        projectId: project.id,
        versionId,
        ownerUserId: user.id,
        quotaBytes,
        expectedSizeBytes: version.sizeBytes,
      });
      if (result.status === 'quota_exceeded') {
        throw paymentRequired('Storage quota exceeded', 'storage_quota_exceeded');
      }
      if (result.status === 'not_found') throw notFound('Project version not found', 'version_not_found');
      if (result.status === 'unavailable' || result.status === 'size_changed') {
        throw conflict('Project version changed during commit', 'version_commit_conflict');
      }
      if (result.status === 'retry') throw conflict('Project version commit must be retried', 'version_commit_retry');

      await repo.markRetentionCandidates(project.id, plan.maxVersionsRetained);
      return {
        project: toProject(await requireOwnedProject(user, id)),
        version: toVersionSummary(result.version as VersionRow),
      };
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
      await requireOwnedProject(user, id);
      if (!(await repo.requestProjectDeletion(user.id, id))) {
        throw notFound('Project not found', 'project_not_found');
      }
      return { success: true };
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
