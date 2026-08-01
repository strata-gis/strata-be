import { describe, expect, it, vi } from 'vitest';
import { createChromaVectorStore } from '../../src/modules/index/chroma-vector-store.js';

describe('Chroma vector store', () => {
  it('derives collection and stable ids server-side and scopes queries by metadata', async () => {
    const collection = {
      upsert: vi.fn(async () => undefined),
      query: vi.fn(async () => ({
        documents: [['parcel notes']],
        metadatas: [[{ workspaceId: 'ws-1', fileId: 'file-1', sourceType: 'file', contentHash: 'hash', source: 'knowledge', chunkIndex: 0, title: 'Notes', path: '', layerId: '' }]],
        distances: [[0.2]],
      })),
      delete: vi.fn(async () => undefined),
      count: vi.fn(async () => 1),
    };
    const client = {
      getOrCreateCollection: vi.fn(async () => collection),
      deleteCollection: vi.fn(async () => undefined),
    } as never;
    const store = createChromaVectorStore(client);
    await store.upsert([{
      workspaceId: 'ws-1', fileId: 'file-1', sourceType: 'file', source: 'knowledge', contentHash: 'hash',
      chunkIndex: 0, text: 'parcel notes', title: 'Notes', embedding: Array(384).fill(0.1),
    }]);
    expect(client.getOrCreateCollection).toHaveBeenCalledWith(expect.objectContaining({ name: 'ws_ws-1', embeddingFunction: null }));
    expect(collection.upsert).toHaveBeenCalledWith(expect.objectContaining({ ids: ['file-1:0:hash'] }));
    const result = await store.search('ws-1', Array(384).fill(0.2), 5);
    expect(collection.query).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: 'ws-1' } }));
    expect(result[0]).toMatchObject({ score: 0.8, file_id: 'file-1', title: 'Notes' });
  });

  it('scopes file deletion by workspace and file metadata', async () => {
    const collection = { delete: vi.fn(async () => undefined) };
    const client = { getOrCreateCollection: vi.fn(async () => collection) } as never;
    await createChromaVectorStore(client).deleteFile('ws-1', 'file-1');
    expect(collection.delete).toHaveBeenCalledWith({ where: { $and: [{ workspaceId: 'ws-1' }, { fileId: 'file-1' }] } });
  });
});
