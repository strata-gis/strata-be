import { createHash } from 'node:crypto';
import { badRequest, notFound } from '../../core/errors.js';
import type { IndexRepository } from './index.repository.js';

const DIMENSION = 384;
const FORBIDDEN_KEYS = new Set(['geometry', 'coordinates', 'datasourceUri', 'datasourceURI', 'wkt']);

function vectorFor(text: string): number[] {
  const digest = createHash('sha256').update(text).digest();
  return Array.from({ length: DIMENSION }, (_, i) => (digest[i % digest.length]! / 255) * 2 - 1);
}

function hasForbiddenPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenPayload);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_KEYS.has(key) || hasForbiddenPayload(child));
}

export function createIndexService(deps: { repo: IndexRepository }) {
  const { repo } = deps;

  async function requireWorkspace(userId: string, workspaceId: string) {
    const workspace = await repo.findWorkspace(userId, workspaceId);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    return workspace;
  }

  return {
    embed(texts: string[]) {
      return { model: 'strata-embedding-384', dimension: DIMENSION, embeddings: texts.map(vectorFor) };
    },

    async upsertChunks(userId: string, workspaceId: string, chunks: Array<Record<string, unknown>>) {
      const workspace = await requireWorkspace(userId, workspaceId);
      if (chunks.some(hasForbiddenPayload)) {
        throw badRequest('Index payload must be metadata-only', 'index_payload_forbidden');
      }
      for (const chunk of chunks) {
        const text = chunk.text ? String(chunk.text) : '';
        await repo.upsertChunk({
          workspaceId: workspace.id,
          sourceType: String(chunk.sourceType ?? 'file'),
          path: chunk.path ? String(chunk.path) : undefined,
          layerId: chunk.layerId ? String(chunk.layerId) : undefined,
          chunkIndex: Number(chunk.chunkIndex ?? 0),
          text,
          contentHash: String(chunk.contentHash ?? createHash('sha1').update(text).digest('hex')),
          providerId: 'strata-cloud',
          modelId: 'strata-embedding-384',
          embedding: vectorFor(text),
        });
      }
      return { upserted: chunks.length };
    },

    async search(userId: string, workspaceId: string, query: string, limit = 10) {
      const workspace = await requireWorkspace(userId, workspaceId);
      const chunks = await repo.listChunks(workspace.id);
      const q = query.toLowerCase();
      return {
        items: chunks.slice(0, limit).map((chunk) => ({
          source_type: chunk.sourceType,
          path: chunk.path,
          layer_id: chunk.layerId,
          chunk_index: chunk.chunkIndex,
          score: chunk.text?.toLowerCase().includes(q) ? 1 : 0.5,
          text: chunk.text,
        })),
      };
    },

    async status(userId: string, workspaceId: string) {
      const workspace = await requireWorkspace(userId, workspaceId);
      return { chunks: await repo.countChunks(workspace.id), dimension: DIMENSION };
    },
  };
}

export type IndexService = ReturnType<typeof createIndexService>;
