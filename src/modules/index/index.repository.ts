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
}

export function createIndexRepository(prisma: Database) {
  return {
    findWorkspace(userId: string, email: string, id: string) {
      return prisma.workspace.findFirst({
        where: {
          id,
          OR: [{ ownerId: userId }, { members: { some: { OR: [{ userId }, { email }] } } }],
        },
      });
    },

    async upsertChunk(input: {
      workspaceId: string;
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

    listChunks(workspaceId: string) {
      return prisma.indexChunk.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' } });
    },

    countChunks(workspaceId: string) {
      return prisma.indexChunk.count({ where: { workspaceId } });
    },

    vectorSearch(workspaceId: string, embedding: number[], limit: number) {
      const vector = vectorLiteral(embedding);
      return prisma.$queryRaw<VectorSearchRow[]>`
        SELECT
          "sourceType" AS source_type,
          "path",
          "layerId" AS layer_id,
          "chunkIndex" AS chunk_index,
          (1 - ("embeddingVector" <=> ${vector}::vector))::float8 AS score,
          "text"
        FROM "index_chunks"
        WHERE "workspaceId" = ${workspaceId} AND "embeddingVector" IS NOT NULL
        ORDER BY "embeddingVector" <=> ${vector}::vector
        LIMIT ${limit}
      `;
    },
  };
}

export type IndexRepository = ReturnType<typeof createIndexRepository>;
