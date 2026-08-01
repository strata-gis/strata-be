import type { IndexRepository } from './index.repository.js';
import type { VectorStore } from './vector-store.js';

export function createPgvectorStore(repo: IndexRepository): VectorStore {
  return {
    kind: 'pgvector',
    async upsert(documents) {
      for (const document of documents) {
        await repo.upsertChunk({
          workspaceId: document.workspaceId,
          indexedFileId: document.fileId,
          sourceType: document.sourceType,
          path: document.path,
          layerId: document.layerId,
          chunkIndex: document.chunkIndex,
          text: document.text,
          contentHash: document.contentHash,
          providerId: 'managed',
          modelId: 'strata-embedding-384',
          metadata: { title: document.title, source: document.source },
          embedding: document.embedding,
        });
      }
    },
    async search(workspaceId, embedding, limit) {
      const rows = await repo.vectorSearch(workspaceId, embedding, limit);
      return rows.map((row) => ({
        source_type: row.source_type,
        path: row.path,
        layer_id: row.layer_id,
        chunk_index: row.chunk_index,
        score: row.score,
        text: row.text ?? '',
        file_id: row.file_id ?? '',
        title: row.title ?? row.source_type,
        source: row.source ?? 'knowledge',
      }));
    },
    async deleteFile(workspaceId, fileId) {
      await repo.deleteLegacyFile(workspaceId, fileId);
    },
    async deleteWorkspace(workspaceId) {
      await repo.deleteLegacyWorkspace(workspaceId);
    },
    count(workspaceId) {
      return repo.countChunks(workspaceId);
    },
  };
}
