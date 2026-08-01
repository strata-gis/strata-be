import { createHash } from 'node:crypto';
import { badRequest, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { IndexEmbeddingTask, IndexPurgeTask, TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { asChromaUnavailable } from './chroma.client.js';
import type { EmbeddingProvider } from './embedding.provider.js';
import type { IndexRepository } from './index.repository.js';
import {
  normalizeContextItems,
  normalizeFileInput,
  normalizeLegacyChunks,
  requireContentOptIn,
  type NormalizedFile,
} from './index.normalization.js';
import type { VectorDocument, VectorStore } from './vector-store.js';

const DIMENSION = 384;
const EMBEDDING_MODEL = 'strata-embedding-384';

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function assertEmbeddingDimension(result: { dimension: number; embeddings: number[][] }): void {
  if (result.dimension !== DIMENSION || result.embeddings.some((embedding) => embedding.length !== DIMENSION)) {
    throw badRequest(`Embedding provider must return ${DIMENSION}-dimensional vectors`, 'embedding_dimension_invalid');
  }
}

function publicFile(row: any) {
  const job = row.jobs?.[0];
  return {
    id: row.id,
    title: row.title,
    path: row.path,
    mimeType: row.mimeType,
    sourceType: row.sourceType,
    source: row.source,
    contentHash: row.contentHash,
    contentOptIn: row.contentOptIn,
    status: row.status,
    uploader: row.uploader ? { id: row.uploader.id, email: row.uploader.email } : row.uploaderEmail ? { id: null, email: row.uploaderEmail } : null,
    lastJob: job ? { id: job.id, type: job.type, status: job.status, error: job.error, createdAt: job.createdAt.toISOString() } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function taskFailureCode(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : 'index_task_failed';
}

export function createIndexService(deps: {
  repo: IndexRepository;
  creditsService: CreditsService;
  taskQueue: TaskQueue;
  embeddingProvider: EmbeddingProvider;
  authorize: WorkspaceAuthorizer;
  vectorStore: VectorStore;
  chromaStore: VectorStore;
}) {
  const { repo, creditsService, taskQueue, embeddingProvider, authorize, vectorStore, chromaStore } = deps;

  async function quoteEmbeddingCredits(texts: string[]): Promise<number> {
    return Math.max(1, await creditsService.quoteCredits(
      EMBEDDING_MODEL,
      texts.reduce((sum, text) => sum + estimateTokens(text), 0),
      0,
    ));
  }

  async function enqueueFile(user: UserContext, workspaceId: string, file: NormalizedFile, source: 'knowledge' | 'chat_promote') {
    const { workspace } = await authorize(user, workspaceId, 'write');
    const texts = file.chunks.map((chunk) => chunk.text);
    const credits = await quoteEmbeddingCredits(texts);
    const accountId = await creditsService.resolveAccountId(user.id);
    const refId = createHash('sha256').update(`${workspace.id}:${file.contentHash}:${source}`).digest('hex');
    const holdId = await creditsService.hold(accountId, credits, { refType: 'index_embedding', refId });
    try {
      const created = await repo.createFileWithJob({
        workspaceId: workspace.id,
        title: file.title,
        path: file.path,
        mimeType: file.mimeType,
        sourceType: file.sourceType,
        source,
        contentHash: file.contentHash,
        uploaderId: user.id,
        uploaderEmail: user.email,
        chatSessionId: file.chatSessionId,
        chatMessageId: file.chatMessageId,
        requesterId: user.id,
        requesterEmail: user.email,
        holdId,
        credits,
        payload: toJsonValue({ chunks: file.chunks }),
      });
      try {
        await taskQueue.enqueue({ kind: 'index-embedding', taskId: `index-embedding-${created.job.id}`, payload: { jobId: created.job.id } });
      } catch (error) {
        await repo.finishJob(created.job.id, created.file.id, false, 'task_enqueue_failed');
        throw error;
      }
      return {
        file: publicFile({ ...created.file, uploader: { id: user.id, email: user.email }, jobs: [created.job] }),
        job: {
          id: created.job.id,
          type: created.job.type,
          status: created.job.status,
          error: created.job.error,
          createdAt: created.job.createdAt.toISOString(),
        },
      };
    } catch (error) {
      await creditsService.release(holdId);
      throw error;
    }
  }

  async function processEmbeddingTask(task: IndexEmbeddingTask): Promise<void> {
    const job = await repo.findJob(task.jobId);
    if (!job || job.type !== 'embedding' || !job.file || job.status === 'done') return;
    const holdId = job.holdId;
    try {
      await repo.markJobRunning(job.id, job.fileId);
      await authorize({ id: job.requesterId ?? '', email: job.requesterEmail ?? '' }, job.workspaceId, 'write');
      const payload = job.payload as { chunks?: Array<{ chunkIndex: number; text: string; contentHash: string; layerId?: string }> } | null;
      const chunks = payload?.chunks;
      if (!chunks?.length) throw badRequest('Embedding job has no chunks', 'index_job_payload_invalid');
      const embedded = await embeddingProvider.embed({ texts: chunks.map((chunk) => chunk.text), role: 'passage' });
      assertEmbeddingDimension(embedded);
      const documents: VectorDocument[] = chunks.map((chunk, index) => ({
        workspaceId: job.workspaceId,
        fileId: job.file!.id,
        sourceType: job.file!.sourceType,
        source: job.file!.source,
        contentHash: chunk.contentHash,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        path: job.file!.path ?? undefined,
        layerId: chunk.layerId,
        title: job.file!.title,
        embedding: embedded.embeddings[index]!,
      }));
      await vectorStore.upsert(documents);
      await repo.finishJob(job.id, job.fileId, true);
      if (holdId) await creditsService.settle(holdId, job.credits ?? 0);
    } catch (error) {
      if (holdId) await creditsService.release(holdId);
      await repo.finishJob(job.id, job.fileId, false, taskFailureCode(error));
      throw error;
    }
  }

  async function processPurgeTask(task: IndexPurgeTask): Promise<void> {
    const job = await repo.findJob(task.jobId);
    if (!job || (job.type !== 'purge_file' && job.type !== 'purge_workspace') || job.status === 'done') return;
    try {
      await repo.markJobRunning(job.id, job.fileId);
      if (job.type === 'purge_file') {
        await authorize({ id: job.requesterId ?? '', email: job.requesterEmail ?? '' }, job.workspaceId, 'write');
        if (job.fileId) {
          await chromaStore.deleteFile(job.workspaceId, job.fileId);
          await repo.deleteLegacyFile(job.workspaceId, job.fileId);
          await repo.finishJob(job.id, job.fileId, true);
          await repo.deleteFileRecord(job.workspaceId, job.fileId);
        }
        return;
      }
      if (job.workspace.ownerId !== job.requesterId || !job.workspace.deletionRequestedAt) {
        throw notFound('Workspace purge authorization is no longer valid', 'workspace_purge_invalid');
      }
      await chromaStore.deleteWorkspace(job.workspaceId);
      await repo.deleteLegacyWorkspace(job.workspaceId);
      await repo.finishJob(job.id, null, true);
      await repo.hardDeleteWorkspace(job.workspaceId);
    } catch (error) {
      await repo.finishJob(job.id, job.fileId, false, taskFailureCode(error));
      throw error;
    }
  }

  return {
    async embed(user: UserContext, texts: string[]) {
      const accountId = await creditsService.resolveAccountId(user.id);
      const credits = await quoteEmbeddingCredits(texts);
      const holdId = await creditsService.hold(accountId, credits, { refType: 'embedding_batch' });
      try {
        const result = await embeddingProvider.embed({ texts, role: 'passage' });
        assertEmbeddingDimension(result);
        await creditsService.settle(holdId, credits);
        return { model: result.model, dimension: result.dimension, embeddings: result.embeddings };
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
    },
    async ingestFile(user: UserContext, workspaceId: string, input: Parameters<typeof normalizeFileInput>[0] & { contentOptIn?: boolean }, source: 'knowledge' | 'chat_promote' = 'knowledge') {
      requireContentOptIn(input.contentOptIn);
      return enqueueFile(user, workspaceId, normalizeFileInput(input), source);
    },
    async ingestContext(user: UserContext, workspaceId: string, input: { contentOptIn?: boolean; items: Array<Record<string, unknown>> }) {
      requireContentOptIn(input.contentOptIn);
      const results = [];
      for (const file of normalizeContextItems(input.items)) results.push(await enqueueFile(user, workspaceId, file, 'knowledge'));
      return { files: results.map((result) => result.file), jobs: results.map((result) => result.job), upserted: 0, queued: results.length };
    },
    async enqueueChunks(user: UserContext, workspaceId: string, input: { contentOptIn?: boolean; chunks: Array<Record<string, unknown>> }) {
      requireContentOptIn(input.contentOptIn);
      const file = normalizeLegacyChunks(input.chunks);
      const result = await enqueueFile(user, workspaceId, file, 'knowledge');
      return { ...result, upserted: 0, queued: file.chunks.length };
    },
    async listFiles(user: UserContext, workspaceId: string) {
      const { workspace } = await authorize(user, workspaceId, 'read');
      return { items: (await repo.listFiles(workspace.id)).map(publicFile) };
    },
    async deleteFile(user: UserContext, workspaceId: string, fileId: string) {
      const { workspace } = await authorize(user, workspaceId, 'write');
      if (!await repo.findFile(workspace.id, fileId)) throw notFound('Indexed file not found', 'indexed_file_not_found');
      const job = await repo.createFilePurgeJob({ workspaceId: workspace.id, fileId, requesterId: user.id, requesterEmail: user.email });
      try {
        await taskQueue.enqueue({ kind: 'index-purge', taskId: `index-purge-${job.id}`, payload: { jobId: job.id } });
      } catch (error) {
        await repo.finishJob(job.id, fileId, false, 'task_enqueue_failed');
        throw error;
      }
      return { status: 'deleting' as const, jobId: job.id };
    },
    async requestWorkspaceDeletion(input: { workspaceId: string; requesterId: string; requesterEmail: string }) {
      const job = await repo.createWorkspacePurgeJob(input);
      try {
        await taskQueue.enqueue({ kind: 'index-purge', taskId: `index-purge-${job.id}`, payload: { jobId: job.id } });
      } catch (error) {
        await repo.cancelWorkspaceDeletion(input.workspaceId, job.id);
        throw error;
      }
      return { jobId: job.id };
    },
    processEmbeddingTask,
    processPurgeTask,
    async search(user: UserContext, workspaceId: string, query: string, limit = 10) {
      const { workspace } = await authorize(user, workspaceId, 'read');
      const embedded = await embeddingProvider.embed({ texts: [query], role: 'query' });
      assertEmbeddingDimension(embedded);
      try {
        return { items: await vectorStore.search(workspace.id, embedded.embeddings[0]!, Math.min(Math.max(limit, 1), 50)) };
      } catch (error) {
        asChromaUnavailable(error);
      }
    },
    async status(user: UserContext, workspaceId: string) {
      const { workspace } = await authorize(user, workspaceId, 'read');
      try {
        const [fileCount, chunkCount, counts] = await Promise.all([
          repo.countFiles(workspace.id),
          vectorStore.count(workspace.id),
          repo.jobCounts(workspace.id),
        ]);
        const jobs = { pending: 0, running: 0, done: 0, failed: 0 };
        for (const count of counts) jobs[count.status] = count._count._all;
        return { vectorStore: vectorStore.kind, fileCount, chunkCount, chunks: chunkCount, dimension: DIMENSION, jobs };
      } catch (error) {
        asChromaUnavailable(error);
      }
    },
  };
}

export type IndexService = ReturnType<typeof createIndexService>;
