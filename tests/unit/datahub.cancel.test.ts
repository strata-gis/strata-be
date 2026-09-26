import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createDataJobCancellation } from '../../src/modules/datahub/datahub.cancel.js';
import { createTreesService } from '../../src/modules/trees/trees.service.js';
import type { TreesPipelineRunner } from '../../src/modules/trees/trees.pipeline.js';

const user = { id: 'user-1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as never;

function cancellationWith(job: { kind: string; status: string; creditHoldId: string | null } | null, cancelledCount = 1) {
  const repo = {
    findJobForUser: vi.fn().mockResolvedValue(job ? { id: 'job-1', ...job } : null),
    cancelJob: vi.fn().mockResolvedValue({ count: cancelledCount }),
    findJobStatus: vi.fn().mockResolvedValue(job ? { status: job.status } : null),
  };
  const creditsService = { release: vi.fn() };
  return { cancellation: createDataJobCancellation({ repo: repo as never, creditsService }), repo, creditsService };
}

describe('Data job cancellation', () => {
  it('cancels a running trees job and releases its credit hold', async () => {
    const { cancellation, repo, creditsService } = cancellationWith({ kind: 'TREES_DETECT', status: 'RUNNING', creditHoldId: 'hold-1' });
    await expect(cancellation.cancel(user, 'job-1', 'trees')).resolves.toEqual({ id: 'job-1', status: 'CANCELLED' });
    expect(repo.cancelJob).toHaveBeenCalledWith('job-1', 'user-1');
    expect(creditsService.release).toHaveBeenCalledWith('hold-1');
  });

  it('reports how a finished job ended without touching its credits', async () => {
    const { cancellation, creditsService } = cancellationWith({ kind: 'AOI_EXTRACT', status: 'SUCCEEDED', creditHoldId: 'hold-1' }, 0);
    await expect(cancellation.cancel(user, 'job-1', 'datahub')).resolves.toEqual({ id: 'job-1', status: 'SUCCEEDED' });
    expect(creditsService.release).not.toHaveBeenCalled();
  });

  it('does not cancel a job of another kind or of another user', async () => {
    const trees = cancellationWith({ kind: 'TREES_DETECT', status: 'RUNNING', creditHoldId: null });
    const error = await trees.cancellation.cancel(user, 'job-1', 'datahub').catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('datahub_job_not_found');
    expect(trees.repo.cancelJob).not.toHaveBeenCalled();

    const missing = cancellationWith(null);
    const notOwned = await missing.cancellation.cancel(user, 'job-1', 'trees').catch((e: unknown) => e);
    expect(isAppError(notOwned) && notOwned.code).toBe('trees_job_not_found');
  });

  it('stops a running trees pipeline once the job is cancelled, and discards its result', async () => {
    let status = 'RUNNING';
    const repo = {
      markJobRunning: vi.fn().mockResolvedValue({ count: 1 }),
      findJobForProcessing: vi.fn().mockResolvedValue({
        id: 'job-trees', userId: 'user-1', bbox: [9.15, 45.44, 9.22, 45.50], creditHoldId: 'hold-trees',
        dataSourceEndpoint: { url: 'https://example.test/GetDataset.php?dataset=LOMBARDIA.zip' },
      }),
      findJobStatus: vi.fn(async () => ({ status })),
      completeJob: vi.fn(),
      failJob: vi.fn().mockResolvedValue({ count: 0 }),
    };
    const creditsService = { release: vi.fn(), settle: vi.fn() };
    const pipelineRunner: TreesPipelineRunner = {
      run: (_input, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
      }),
    };
    const cancellation = createDataJobCancellation({ repo: repo as never, creditsService });
    const service = createTreesService({
      repo, creditsService, pipelineRunner, pipelineMode: 'local-test', artifactTtlSeconds: 3600,
      jobCancellation: { watch: (jobId: string) => cancellation.watch(jobId, 20) },
    } as never);

    const processing = service.processDetect({ jobId: 'job-trees', region: 'lombardia' } as never);
    setTimeout(() => { status = 'CANCELLED'; }, 50);
    await processing;

    expect(repo.completeJob).not.toHaveBeenCalled();
    expect(creditsService.settle).not.toHaveBeenCalled();
    expect(creditsService.release).toHaveBeenCalledWith('hold-trees');
  });
});
