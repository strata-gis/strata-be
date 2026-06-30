import type { Database } from '../../core/prisma.js';

export function createIndexRepository(prisma: Database) {
  return {
    findWorkspace(ownerId: string, id: string) {
      return prisma.workspace.findFirst({ where: { id, ownerId } });
    },

    upsertChunk(input: {
      workspaceId: string;
      sourceType: string;
      path?: string;
      layerId?: string;
      chunkIndex: number;
      text?: string;
      contentHash: string;
      providerId: string;
      modelId: string;
      embedding: number[];
    }) {
      const { workspaceId, contentHash, ...data } = input;
      return prisma.indexChunk.upsert({
        where: { workspaceId_contentHash: { workspaceId, contentHash } },
        create: { workspaceId, contentHash, ...data, embeddingDimension: data.embedding.length },
        update: { ...data, embeddingDimension: data.embedding.length },
      });
    },

    listChunks(workspaceId: string) {
      return prisma.indexChunk.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' } });
    },

    countChunks(workspaceId: string) {
      return prisma.indexChunk.count({ where: { workspaceId } });
    },
  };
}

export type IndexRepository = ReturnType<typeof createIndexRepository>;
