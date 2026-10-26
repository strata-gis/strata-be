import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createHttpGisWorkerExecutor } from '../../src/modules/public-api/gis-worker.executor.js';

function wireArtifact(content: string, overrides: Record<string, unknown> = {}) {
  const bytes = Buffer.from(content);
  return {
    name: 'report.json',
    role: 'report',
    format: 'JSON',
    downloadable: true,
    contentBase64: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...overrides,
  };
}

function response(artifacts: unknown[]) {
  return new Response(JSON.stringify({
    worker: 'qgis-test',
    summary: 'Checked.',
    metrics: { checks: 1 },
    decisionCase: { requiresExpertReview: true },
    artifacts,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('GIS worker HTTP executor', () => {
  it('authenticates the request and verifies artifact bytes', async () => {
    const fetchImpl = vi.fn(async () => response([wireArtifact('{"ok":true}')])) as unknown as typeof fetch;
    const executor = createHttpGisWorkerExecutor('http://127.0.0.1:38080', 'secret', fetchImpl);

    const output = await executor.run({ runId: 'run_1', kind: 'agent:urban_green', payload: { fixture: 'urban-green-v1' } });

    expect(output.artifacts[0]?.content.toString('utf8')).toBe('{"ok":true}');
    expect(fetchImpl).toHaveBeenCalledWith(new URL('http://127.0.0.1:38080/run'), expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'x-strata-worker-secret': 'secret' }),
    }));
  });

  it('fails closed on tampering and unsafe artifact metadata', async () => {
    const tampered = vi.fn(async () => response([wireArtifact('x', { sha256: '0'.repeat(64) })])) as unknown as typeof fetch;
    await expect(createHttpGisWorkerExecutor('http://worker', 's', tampered).run({ runId: 'r', kind: 'agent:urban_green', payload: {} }))
      .rejects.toThrow(/hash mismatch/);

    const reserved = vi.fn(async () => response([wireArtifact('x', { name: 'result.json' })])) as unknown as typeof fetch;
    await expect(createHttpGisWorkerExecutor('http://worker', 's', reserved).run({ runId: 'r', kind: 'agent:urban_green', payload: {} }))
      .rejects.toThrow(/reserved artifact/);
  });
});
