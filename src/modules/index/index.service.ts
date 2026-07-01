import { createHash } from 'node:crypto';
import { badRequest, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { IndexEmbeddingTask, TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EmbeddingProvider } from './embedding.provider.js';
import type { IndexRepository } from './index.repository.js';

const DIMENSION = 384;
const EMBEDDING_MODEL = 'strata-embedding-384';
const FORBIDDEN_KEYS = new Set(['geometry', 'coordinates', 'datasourceUri', 'datasourceURI', 'wkt']);
const CONTEXT_SOURCES = new Set(['layer', 'pdf', 'image', 'rule', 'skill']);
const CHUNK_SIZE = 1800;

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

function assertEmbeddingDimension(result: { dimension: number; embeddings: number[][] }): void {
  if (result.dimension !== DIMENSION || result.embeddings.some((embedding) => embedding.length !== DIMENSION)) {
    throw badRequest(`Embedding provider must return ${DIMENSION}-dimensional vectors`, 'embedding_dimension_invalid');
  }
}

function contextText(item: Record<string, unknown>): string {
  return String(item.text ?? item.ocrText ?? item.caption ?? '').trim();
}

function splitText(text: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += CHUNK_SIZE) {
    chunks.push(text.slice(i, i + CHUNK_SIZE));
  }
  return chunks.length > 0 ? chunks : [''];
}

function contextItemsToChunks(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return items.flatMap((item) => {
    const sourceType = String(item.sourceType ?? '');
    if (!CONTEXT_SOURCES.has(sourceType)) throw badRequest(`Unsupported context source: ${sourceType}`, 'context_source_invalid');
    const text = contextText(item);
    if (!text) throw badRequest('Context item text, ocrText, or caption is required', 'context_text_required');
    return splitText(text).map((part, index) => ({
      sourceType,
      path: item.path ? String(item.path) : undefined,
      layerId: item.layerId ? String(item.layerId) : undefined,
      chunkIndex: Number(item.chunkIndex ?? index),
      text: part,
      contentHash: createHash('sha1').update(`${sourceType}:${item.path ?? ''}:${index}:${part}`).digest('hex'),
      metadata: toJsonValue({
        title: item.title ? String(item.title) : undefined,
        mimeType: item.mimeType ? String(item.mimeType) : undefined,
      }),
    }));
  });
}

function taskIdFor(workspaceId: string, chunks: Array<Record<string, unknown>>): string {
  const digest = createHash('sha1').update(JSON.stringify(chunks)).digest('hex').slice(0, 24);
  return `index-embedding-${workspaceId}-${digest}`;
}

export function createIndexService(deps: {
  repo: IndexRepository;
  creditsService: CreditsService;
  taskQueue: TaskQueue;
  embeddingProvider: EmbeddingProvider;
}) {
  const { repo, creditsService, taskQueue, embeddingProvider } = deps;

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
    const texts = chunks.map(chunkText);
    const embedded = await embeddingProvider.embed({ texts, role: 'passage' });
    assertEmbeddingDimension(embedded);
    for (const [index, chunk] of chunks.entries()) {
      const text = chunkText(chunk);
      await repo.upsertChunk({
        workspaceId,
        sourceType: String(chunk.sourceType ?? 'file'),
        path: chunk.path ? String(chunk.path) : undefined,
        layerId: chunk.layerId ? String(chunk.layerId) : undefined,
        chunkIndex: Number(chunk.chunkIndex ?? 0),
        text,
        contentHash: String(chunk.contentHash ?? createHash('sha1').update(text).digest('hex')),
        providerId: embedded.providerId,
        modelId: embedded.model,
        metadata: chunk.metadata && typeof chunk.metadata === 'object' ? toJsonValue(chunk.metadata) : undefined,
        embedding: embedded.embeddings[index]!,
      });
    }
  }

  async function enqueueChunks(user: UserContext, workspaceId: string, chunks: Array<Record<string, unknown>>) {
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
        const result = await embeddingProvider.embed({ texts, role: 'passage' });
        assertEmbeddingDimension(result);
        await creditsService.settle(holdId, actualCredits);
        return { model: result.model, dimension: result.dimension, embeddings: result.embeddings };
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
    },

    enqueueChunks,

    async ingestContext(user: UserContext, workspaceId: string, input: { contentOptIn?: boolean; items: Array<Record<string, unknown>> }) {
      if (input.contentOptIn !== true) {
        throw badRequest('Explicit content opt-in is required for PDF, image, rules, and skills indexing', 'content_opt_in_required');
      }
      if (input.items.some(hasForbiddenPayload)) {
        throw badRequest('Context payload must not include geometry, coordinates, or datasource URIs', 'index_payload_forbidden');
      }
      return enqueueChunks(user, workspaceId, contextItemsToChunks(input.items));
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
      const embedded = await embeddingProvider.embed({ texts: [query], role: 'query' });
      assertEmbeddingDimension(embedded);
      const rows = await repo.vectorSearch(workspace.id, embedded.embeddings[0]!, limit);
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
