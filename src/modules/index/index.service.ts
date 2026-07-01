import { createHash } from 'node:crypto';
import { badRequest, notFound } from '../../core/errors.js';
import type { IndexEmbeddingTask, TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { IndexRepository } from './index.repository.js';

const DIMENSION = 384;
const EMBEDDING_MODEL = 'strata-embedding-384';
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

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function chunkText(chunk: Record<string, unknown>): string {
  return chunk.text ? String(chunk.text) : '';
}

function taskIdFor(workspaceId: string, chunks: Array<Record<string, unknown>>): string {
  const digest = createHash('sha1').update(JSON.stringify(chunks)).digest('hex').slice(0, 24);
  return `index-embedding-${workspaceId}-${digest}`;
}

export function createIndexService(deps: {
  repo: IndexRepository;
  creditsService: CreditsService;
  taskQueue: TaskQueue;
}) {
  const { repo, creditsService, taskQueue } = deps;

  async function requireWorkspace(user: UserContext, workspaceId: string) {
    const workspace = await repo.findWorkspace(user.id, user.email, workspaceId);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    return workspace;
  }

  async function quoteEmbeddingCredits(texts: string[]): Promise<number> {
    const inputTokens = texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    return Math.max(1, await creditsService.quoteCredits(EMBEDDING_MODEL, inputTokens, 0));
  }

  async function upsertChunkRows(workspaceId: string, chunks: Array<Record<string, unknown>>): Promise<void> {
    for (const chunk of chunks) {
      const text = chunkText(chunk);
      await repo.upsertChunk({
        workspaceId,
        sourceType: String(chunk.sourceType ?? 'file'),
        path: chunk.path ? String(chunk.path) : undefined,
        layerId: chunk.layerId ? String(chunk.layerId) : undefined,
        chunkIndex: Number(chunk.chunkIndex ?? 0),
        text,
        contentHash: String(chunk.contentHash ?? createHash('sha1').update(text).digest('hex')),
        providerId: 'strata-cloud',
        modelId: EMBEDDING_MODEL,
        embedding: vectorFor(text),
      });
    }
  }

  return {
    async embed(user: UserContext, texts: string[]) {
      const accountId = await creditsService.resolveAccountId(user.id);
      const actualCredits = await quoteEmbeddingCredits(texts);
      const holdId = await creditsService.hold(accountId, actualCredits, {
        refType: 'embedding_batch',
        refId: createHash('sha1').update(JSON.stringify(texts)).digest('hex'),
      });
      try {
        const result = { model: EMBEDDING_MODEL, dimension: DIMENSION, embeddings: texts.map(vectorFor) };
        await creditsService.settle(holdId, actualCredits);
        return result;
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
    },

    async enqueueChunks(user: UserContext, workspaceId: string, chunks: Array<Record<string, unknown>>) {
      const workspace = await requireWorkspace(user, workspaceId);
      if (chunks.some(hasForbiddenPayload)) {
        throw badRequest('Index payload must be metadata-only', 'index_payload_forbidden');
      }
      const actualCredits = await quoteEmbeddingCredits(chunks.map(chunkText));
      const accountId = await creditsService.resolveAccountId(user.id);
      const taskId = taskIdFor(workspace.id, chunks);
      const holdId = await creditsService.hold(accountId, actualCredits, {
        refType: 'index_embedding',
        refId: taskId,
      });
      try {
        await taskQueue.enqueue({
          kind: 'index-embedding',
          taskId,
          payload: { workspaceId: workspace.id, chunks, holdId, actualCredits },
        });
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
      return { upserted: 0, queued: chunks.length };
    },

    async processEmbeddingTask(task: IndexEmbeddingTask): Promise<void> {
      try {
        await upsertChunkRows(task.workspaceId, task.chunks);
        await creditsService.settle(task.holdId, task.actualCredits);
      } catch (error) {
        await creditsService.release(task.holdId);
        throw error;
      }
    },

    async search(user: UserContext, workspaceId: string, query: string, limit = 10) {
      const workspace = await requireWorkspace(user, workspaceId);
      const rows = await repo.vectorSearch(workspace.id, vectorFor(query), limit);
      return {
        items: rows.map((row) => ({
          source_type: row.source_type,
          path: row.path,
          layer_id: row.layer_id,
          chunk_index: row.chunk_index,
          score: row.score,
          text: row.text,
        })),
      };
    },

    async status(user: UserContext, workspaceId: string) {
      const workspace = await requireWorkspace(user, workspaceId);
      return { chunks: await repo.countChunks(workspace.id), dimension: DIMENSION };
    },
  };
}

export type IndexService = ReturnType<typeof createIndexService>;
