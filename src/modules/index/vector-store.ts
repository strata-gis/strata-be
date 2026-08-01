export interface VectorDocument {
  workspaceId: string;
  fileId: string;
  sourceType: string;
  source: 'knowledge' | 'chat_promote';
  contentHash: string;
  chunkIndex: number;
  text: string;
  path?: string;
  layerId?: string;
  title: string;
  embedding: number[];
}

export interface VectorSearchItem {
  source_type: string;
  path: string | null;
  layer_id: string | null;
  chunk_index: number;
  score: number;
  text: string;
  file_id: string;
  title: string;
  source: string;
}

export interface VectorStore {
  readonly kind: 'chroma' | 'pgvector';
  upsert(documents: VectorDocument[]): Promise<void>;
  search(workspaceId: string, embedding: number[], limit: number): Promise<VectorSearchItem[]>;
  deleteFile(workspaceId: string, fileId: string): Promise<void>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  count(workspaceId: string): Promise<number>;
}

export function vectorId(document: Pick<VectorDocument, 'fileId' | 'chunkIndex' | 'contentHash'>): string {
  return `${document.fileId}:${document.chunkIndex}:${document.contentHash}`;
}
