import { createHash } from 'node:crypto';
import { badRequest } from '../../core/errors.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import { formatContentType } from '../datahub/artifact-resolvers.js';
import type { AgentJobsRepository } from './agent-jobs.repository.js';

export type ArtifactRole = 'input' | 'output' | 'report' | 'layer' | 'decision_case' | 'internal';

export interface StoredFile {
  name: string;
  path: string;
  sha256: string;
  sizeBytes: number;
  format: string;
  role: ArtifactRole;
}

export interface JobFiles {
  /** Write-once: storing identical bytes again (a replay) succeeds, different bytes fail. */
  put(name: string, content: Buffer | string, meta: { role: ArtifactRole; format: string; downloadable?: boolean }): Promise<StoredFile>;
  readJson<T = unknown>(path: string, sha256?: string): Promise<T>;
  /** Stores an operation output that must not live in the database. */
  spill(key: string, value: unknown): Promise<{ spilled: true; path: string; sha256: string; sizeBytes: number }>;
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,80}(?:\/[a-z0-9][a-z0-9._-]{0,80}){0,2}$/u;

export function jobArtifactPath(jobId: string, name: string): string {
  return `agent-jobs/${jobId}/${name}`;
}

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function createJobFiles(deps: {
  storage: ArtifactStorage;
  repo: Pick<AgentJobsRepository, 'upsertArtifact'>;
  jobId: string;
  ttlMs: number;
}): JobFiles {
  async function put(name: string, content: Buffer | string, meta: { role: ArtifactRole; format: string; downloadable?: boolean }) {
    if (!NAME.test(name) || name.includes('..')) throw badRequest(`Invalid artifact name ${name}`, 'agent_job_artifact_name');
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const digest = sha256(bytes);
    const path = jobArtifactPath(deps.jobId, name);
    const contentType = formatContentType(meta.format);
    try {
      await deps.storage.put(path, bytes, contentType);
    } catch (error) {
      const existing = await deps.storage.read(path).catch(() => null);
      if (!existing || sha256(existing) !== digest) throw error;
    }
    await deps.repo.upsertArtifact({ jobId: deps.jobId, name, role: meta.role, storagePath: path, contentType,
      format: meta.format.toUpperCase(), sizeBytes: bytes.length, sha256: digest, downloadable: meta.downloadable ?? false,
      expiresAt: new Date(Date.now() + deps.ttlMs) });
    return { name, path, sha256: digest, sizeBytes: bytes.length, format: meta.format.toUpperCase(), role: meta.role };
  }

  return {
    put,
    async readJson<T = unknown>(path: string, expected?: string): Promise<T> {
      const bytes = await deps.storage.read(path);
      if (expected && sha256(bytes) !== expected) throw badRequest(`Artifact ${path} changed since it was written`, 'agent_job_artifact_tampered');
      return JSON.parse(bytes.toString('utf8')) as T;
    },
    async spill(key: string, value: unknown) {
      const bytes = Buffer.from(JSON.stringify(value ?? null), 'utf8');
      const safeKey = key.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').slice(0, 60) || 'op';
      const stored = await put(`ops/${safeKey}-${sha256(bytes).slice(0, 12)}.json`, bytes, { role: 'internal', format: 'JSON' });
      return { spilled: true as const, path: stored.path, sha256: stored.sha256, sizeBytes: stored.sizeBytes };
    },
  };
}
