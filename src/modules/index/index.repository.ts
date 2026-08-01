import type { Database } from '../../core/prisma.js';
import type { Prisma } from '../../generated/prisma/index.js';

function vectorLiteral(values: number[]): string {
  return `[${values.map((value) => Number(value.toFixed(6))).join(',')}]`;
}

export interface VectorSearchRow {
  source_type: string;
  path: string | null;
  layer_id: string | null;
  chunk_index: number;
  score: number;
  text: string | null;
  file_id: string | null;
  title: string | null;
  source: string | null;
}

export function createIndexRepository(prisma: Database) {
  return {
    async createFileWithJob(input: {
      workspaceId: string;
      title: string;
      path?: string;
      mimeType: string;
      sourceType: string;
      source: 'knowledge' | 'chat_promote';
      contentHash: string;
      uploaderId: string;
      uploaderEmail: string;
      chatSessionId?: string;
      chatMessageId?: string;
      requesterId: string;
      requesterEmail: string;
      holdId: string;
      credits: number;
      payload: Prisma.InputJsonValue;
    }) {
      return prisma.$transaction(async (tx) => {
        const file = await tx.indexedFile.upsert({
          where: {
            workspaceId_contentHash_source: {
              workspaceId: input.workspaceId,
              contentHash: input.contentHash,
              source: input.source,
            },
          },
          create: {
            workspaceId: input.workspaceId,
            title: input.title,
            path: input.path,
            mimeType: input.mimeType,
            sourceType: input.sourceType,
            source: input.source,
            contentHash: input.contentHash,
            uploaderId: input.uploaderId,
            uploaderEmail: input.uploaderEmail,
            contentOptIn: true,
            chatSessionId: input.chatSessionId,
            chatMessageId: input.chatMessageId,
          },
          update: {
            title: input.title,
            path: input.path,
            mimeType: input.mimeType,
            sourceType: input.sourceType,
            uploaderId: input.uploaderId,
            uploaderEmail: input.uploaderEmail,
            contentOptIn: true,
            status: 'pending',
            chatSessionId: input.chatSessionId,
            chatMessageId: input.chatMessageId,
          },
        });
        const job = await tx.indexJob.create({
          data: {
            workspaceId: input.workspaceId,
            fileId: file.id,
            type: 'embedding',
            requesterId: input.requesterId,
            requesterEmail: input.requesterEmail,
            holdId: input.holdId,
            credits: input.credits,
            payload: input.payload,
          },
        });
        return { file, job };
      });
    },

    listFiles(workspaceId: string) {
      return prisma.indexedFile.findMany({
        where: { workspaceId },
        include: {
          uploader: { select: { id: true, email: true } },
          jobs: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { updatedAt: 'desc' },
      });
    },

    findFile(workspaceId: string, fileId: string) {
      return prisma.indexedFile.findFirst({ where: { id: fileId, workspaceId } });
    },

    findJob(jobId: string) {
      return prisma.indexJob.findUnique({ where: { id: jobId }, include: { file: true, workspace: true } });
    },

    markJobRunning(jobId: string, fileId?: string | null) {
      return prisma.$transaction([
        prisma.indexJob.update({ where: { id: jobId }, data: { status: 'running', startedAt: new Date(), error: null } }),
        ...(fileId
          ? [prisma.indexedFile.update({ where: { id: fileId }, data: { status: 'running' } })]
          : []),
      ]);
    },

    finishJob(jobId: string, fileId: string | null | undefined, success: boolean, error?: string) {
      return prisma.$transaction([
        prisma.indexJob.update({
          where: { id: jobId },
          data: { status: success ? 'done' : 'failed', error, finishedAt: new Date() },
        }),
        ...(fileId
          ? [prisma.indexedFile.update({ where: { id: fileId }, data: { status: success ? 'done' : 'failed' } })]
          : []),
      ]);
    },

    async createFilePurgeJob(input: { workspaceId: string; fileId: string; requesterId: string; requesterEmail: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.indexedFile.update({ where: { id: input.fileId }, data: { status: 'deleting' } });
        return tx.indexJob.create({ data: { ...input, type: 'purge_file' } });
      });
    },

    createWorkspacePurgeJob(input: { workspaceId: string; requesterId: string; requesterEmail: string }) {
      return prisma.$transaction(async (tx) => {
        await tx.workspace.update({ where: { id: input.workspaceId }, data: { deletionRequestedAt: new Date() } });
        return tx.indexJob.create({ data: { ...input, type: 'purge_workspace' } });
      });
    },

    countFiles(workspaceId: string) {
      return prisma.indexedFile.count({ where: { workspaceId } });
    },

    jobCounts(workspaceId: string) {
      return prisma.indexJob.groupBy({ by: ['status'], where: { workspaceId }, _count: { _all: true } });
    },

    async upsertChunk(input: {
      workspaceId: string;
      indexedFileId?: string;
      sourceType: string;
      path?: string;
      layerId?: string;
      chunkIndex: number;
      text?: string;
      contentHash: string;
      providerId: string;
      modelId: string;
      metadata?: Prisma.InputJsonValue;
      embedding: number[];
    }) {
      const { workspaceId, contentHash, ...data } = input;
      const row = await prisma.indexChunk.upsert({
        where: { workspaceId_contentHash: { workspaceId, contentHash } },
        create: { workspaceId, contentHash, ...data, embeddingDimension: data.embedding.length },
        update: { ...data, embeddingDimension: data.embedding.length },
      });
      await prisma.$executeRaw`
        UPDATE "index_chunks"
        SET "embeddingVector" = ${vectorLiteral(input.embedding)}::vector
        WHERE "id" = ${row.id}
      `;
      return row;
    },

    countChunks(workspaceId: string) {
      return prisma.indexChunk.count({ where: { workspaceId } });
    },

    vectorSearch(workspaceId: string, embedding: number[], limit: number) {
      const vector = vectorLiteral(embedding);
      return prisma.$queryRaw<VectorSearchRow[]>`
        SELECT c."sourceType" AS source_type, c."path", c."layerId" AS layer_id,
          c."chunkIndex" AS chunk_index,
          (1 - (c."embeddingVector" <=> ${vector}::vector))::float8 AS score,
          c."text", c."indexedFileId" AS file_id,
          COALESCE(f."title", c."path", c."sourceType") AS title,
          COALESCE(f."source"::text, 'knowledge') AS source
        FROM "index_chunks" c
        LEFT JOIN "indexed_files" f ON f."id" = c."indexedFileId"
        WHERE c."workspaceId" = ${workspaceId} AND c."embeddingVector" IS NOT NULL
        ORDER BY c."embeddingVector" <=> ${vector}::vector
        LIMIT ${limit}
      `;
    },

    deleteLegacyFile(workspaceId: string, fileId: string) {
      return prisma.indexChunk.deleteMany({ where: { workspaceId, indexedFileId: fileId } });
    },

    deleteLegacyWorkspace(workspaceId: string) {
      return prisma.indexChunk.deleteMany({ where: { workspaceId } });
    },

    deleteFileRecord(workspaceId: string, fileId: string) {
      return prisma.indexedFile.deleteMany({ where: { id: fileId, workspaceId } });
    },

    hardDeleteWorkspace(workspaceId: string) {
      return prisma.workspace.delete({ where: { id: workspaceId } });
    },

    cancelWorkspaceDeletion(workspaceId: string, jobId: string) {
      return prisma.$transaction([
        prisma.workspace.update({ where: { id: workspaceId }, data: { deletionRequestedAt: null } }),
        prisma.indexJob.update({ where: { id: jobId }, data: { status: 'failed', error: 'task_enqueue_failed', finishedAt: new Date() } }),
      ]);
    },

    listLegacyChunksWithoutFile() {
      return prisma.indexChunk.findMany({ where: { indexedFileId: null }, orderBy: [{ workspaceId: 'asc' }, { createdAt: 'asc' }] });
    },

    attachLegacyChunk(chunkId: string, indexedFileId: string) {
      return prisma.indexChunk.update({ where: { id: chunkId }, data: { indexedFileId } });
    },

    upsertBackfillFile(input: {
      workspaceId: string;
      title: string;
      path?: string;
      mimeType: string;
      sourceType: string;
      contentHash: string;
    }) {
      return prisma.indexedFile.upsert({
        where: {
          workspaceId_contentHash_source: {
            workspaceId: input.workspaceId,
            contentHash: input.contentHash,
            source: 'knowledge',
          },
        },
        create: { ...input, source: 'knowledge', contentOptIn: true, status: 'done' },
        update: { status: 'done' },
      });
    },
  };
}

export type IndexRepository = ReturnType<typeof createIndexRepository>;
