import { describe, expect, it, vi } from 'vitest';
import { notFound } from '../../src/core/errors.js';
import { createIndexService } from '../../src/modules/index/index.service.js';

describe('index service workers', () => {
  it('rechecks membership before embedding, writes no vectors, and releases the hold', async () => {
    const release = vi.fn(async () => undefined);
    const settle = vi.fn(async () => undefined);
    const embed = vi.fn(async () => ({ model: 'test', dimension: 384, embeddings: [Array(384).fill(0)] }));
    const upsert = vi.fn(async () => undefined);
    const finishJob = vi.fn(async () => undefined);
    const authorize = vi.fn(async () => {
      throw notFound('Workspace not found', 'workspace_not_found');
    });
    const repo = {
      findJob: vi.fn(async () => ({
        id: 'job-1',
        type: 'embedding',
        status: 'pending',
        workspaceId: 'workspace-1',
        fileId: 'file-1',
        requesterId: 'removed-member',
        requesterEmail: 'removed@example.com',
        holdId: 'hold-1',
        credits: 3,
        payload: { chunks: [{ chunkIndex: 0, text: 'private workspace text', contentHash: 'hash-1' }] },
        file: {
          id: 'file-1',
          sourceType: 'file',
          source: 'knowledge',
          title: 'Private notes',
          path: null,
        },
        workspace: { id: 'workspace-1', ownerId: 'owner-1', deletionRequestedAt: null },
      })),
      markJobRunning: vi.fn(async () => undefined),
      finishJob,
    };
    const store = {
      kind: 'chroma',
      upsert,
      search: vi.fn(),
      deleteFile: vi.fn(),
      deleteWorkspace: vi.fn(),
      count: vi.fn(),
    };
    const service = createIndexService({
      repo: repo as never,
      creditsService: { release, settle } as never,
      taskQueue: { enqueue: vi.fn() } as never,
      embeddingProvider: { embed } as never,
      authorize: authorize as never,
      vectorStore: store as never,
      chromaStore: store as never,
    });

    await expect(service.processEmbeddingTask({ jobId: 'job-1' })).rejects.toMatchObject({ code: 'workspace_not_found' });
    expect(authorize).toHaveBeenCalledWith(
      { id: 'removed-member', email: 'removed@example.com' },
      'workspace-1',
      'write',
    );
    expect(embed).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith('hold-1');
    expect(settle).not.toHaveBeenCalled();
    expect(finishJob).toHaveBeenCalledWith('job-1', 'file-1', false, 'workspace_not_found');
  });
});
