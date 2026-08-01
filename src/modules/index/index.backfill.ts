import { createHash } from 'node:crypto';
import type { IndexRepository } from './index.repository.js';
import type { VectorDocument, VectorStore } from './vector-store.js';

function groupKey(row: { workspaceId: string; sourceType: string; path: string | null }): string {
  return `${row.workspaceId}\u0000${row.sourceType}\u0000${row.path ?? ''}`;
}

function titleFor(row: { sourceType: string; path: string | null }): string {
  return row.path?.split(/[\\/]/).pop() || `Legacy ${row.sourceType}`;
}

function mimeFor(sourceType: string): string {
  if (sourceType === 'pdf') return 'application/pdf';
  if (sourceType === 'image') return 'image/jpeg';
  return 'text/plain';
}

export function createLegacyBackfill(deps: { repo: IndexRepository; chromaStore: VectorStore }) {
  return async (options: { dryRun: boolean }): Promise<{ groups: number; chunks: number; dryRun: boolean }> => {
    const rows = await deps.repo.listLegacyChunksWithoutFile();
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = groupKey(row);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    if (options.dryRun) return { groups: groups.size, chunks: rows.length, dryRun: true };
    for (const group of groups.values()) {
      const first = group[0]!;
      const contentHash = createHash('sha256')
        .update(group.map((row) => `${row.contentHash}:${row.text ?? ''}`).join('\n'))
        .digest('hex');
      const file = await deps.repo.upsertBackfillFile({
        workspaceId: first.workspaceId,
        title: titleFor(first),
        path: first.path ?? undefined,
        mimeType: mimeFor(first.sourceType),
        sourceType: first.sourceType,
        contentHash,
      });
      const documents: VectorDocument[] = group
        .filter((row) => row.embedding.length === 384 && row.text)
        .map((row) => ({
          workspaceId: row.workspaceId,
          fileId: file.id,
          sourceType: row.sourceType,
          source: 'knowledge',
          contentHash,
          chunkIndex: row.chunkIndex,
          text: row.text!,
          path: row.path ?? undefined,
          layerId: row.layerId ?? undefined,
          title: file.title,
          embedding: row.embedding,
        }));
      await deps.chromaStore.upsert(documents);
      for (const row of group) await deps.repo.attachLegacyChunk(row.id, file.id);
    }
    return { groups: groups.size, chunks: rows.length, dryRun: false };
  };
}
