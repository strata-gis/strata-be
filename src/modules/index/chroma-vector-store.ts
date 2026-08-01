import type { ChromaClient, Metadata } from 'chromadb';
import { createChromaFailure } from './chroma.client.js';
import { vectorId, type VectorDocument, type VectorSearchItem, type VectorStore } from './vector-store.js';

function collectionName(workspaceId: string): string {
  return `ws_${workspaceId}`;
}

function metadata(document: VectorDocument): Metadata {
  return {
    workspaceId: document.workspaceId,
    fileId: document.fileId,
    sourceType: document.sourceType,
    contentHash: document.contentHash,
    source: document.source,
    chunkIndex: document.chunkIndex,
    path: document.path ?? '',
    layerId: document.layerId ?? '',
    title: document.title,
  };
}

function stringMeta(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberMeta(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

export function createChromaVectorStore(client: ChromaClient): VectorStore {
  async function collection(workspaceId: string) {
    return client.getOrCreateCollection({
      name: collectionName(workspaceId),
      configuration: { hnsw: { space: 'cosine' } },
      embeddingFunction: null,
    });
  }

  return {
    kind: 'chroma',
    async upsert(documents) {
      if (documents.length === 0) return;
      try {
        const target = await collection(documents[0]!.workspaceId);
        await target.upsert({
          ids: documents.map(vectorId),
          embeddings: documents.map((item) => item.embedding),
          documents: documents.map((item) => item.text),
          metadatas: documents.map(metadata),
        });
      } catch (error) {
        throw createChromaFailure(error);
      }
    },
    async search(workspaceId, embedding, limit) {
      try {
        const target = await collection(workspaceId);
        const result = await target.query({
          queryEmbeddings: [embedding],
          nResults: limit,
          where: { workspaceId },
          include: ['documents', 'metadatas', 'distances'],
        });
        const documents = result.documents[0] ?? [];
        const metadatas = result.metadatas[0] ?? [];
        const distances = result.distances[0] ?? [];
        return documents.map((text, index): VectorSearchItem => {
          const meta = metadatas[index] ?? {};
          return {
            source_type: stringMeta(meta.sourceType),
            path: stringMeta(meta.path) || null,
            layer_id: stringMeta(meta.layerId) || null,
            chunk_index: numberMeta(meta.chunkIndex),
            score: 1 - Number(distances[index] ?? 1),
            text: text ?? '',
            file_id: stringMeta(meta.fileId),
            title: stringMeta(meta.title),
            source: stringMeta(meta.source),
          };
        });
      } catch (error) {
        throw createChromaFailure(error);
      }
    },
    async deleteFile(workspaceId, fileId) {
      try {
        const target = await collection(workspaceId);
        await target.delete({ where: { $and: [{ workspaceId }, { fileId }] } });
      } catch (error) {
        throw createChromaFailure(error);
      }
    },
    async deleteWorkspace(workspaceId) {
      try {
        await client.deleteCollection({ name: collectionName(workspaceId) });
      } catch (error) {
        const code = (error as { name?: unknown }).name;
        if (code !== 'ChromaNotFoundError') throw createChromaFailure(error);
      }
    },
    async count(workspaceId) {
      try {
        return await (await collection(workspaceId)).count();
      } catch (error) {
        throw createChromaFailure(error);
      }
    },
  };
}
