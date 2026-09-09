import { afterEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
const http = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/public-http.js', () => ({ openPublicStream: http, publicMetadata: vi.fn() }));
vi.mock('../../src/modules/discovery/discovery.gdal.js', () => ({ inspectGisFiles: async () => { throw new Error('No readable GIS layer'); } }));
import { acquireWithRetry, type AcquisitionProgress } from '../../src/modules/discovery/discovery.acquire.js';
import type { DiscoveryCandidate } from '../../src/modules/discovery/discovery.candidates.js';
import type { SelectionItem } from '../../src/modules/discovery/discovery.requests.repository.js';
const candidate = { distribution: { protocol: 'HTTP', url: 'https://example.test/synthetic.zip' } } as DiscoveryCandidate;
const selection = { candidateId: 'synthetic', mode: 'file', maxBytes: 1_048_576, maxCredits: 1, allowUnverifiedContent: true } as SelectionItem;
const directories: string[] = [];
afterEach(async () => { http.mockReset(); for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
async function directory() { const path = await mkdtemp(join(tmpdir(), 'acquisition-test-')); directories.push(path); return path; }
function response(stream: Readable, length: number) { return Object.assign(stream, { statusCode: 200, headers: { 'content-length': String(length) } }); }
it('records bytes and actual tabular contents when the authorized attempt fails GIS validation', async () => {
  const zip = new ZipFile(); const chunks: Buffer[] = [];
  const ready = (async () => { for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk)); })();
  zip.addBuffer(Buffer.from('id,value\n1,synthetic\n'), 'table.csv'); zip.end(); await ready;
  const data = Buffer.concat(chunks); http.mockResolvedValue(response(Readable.from([data]), data.length));
  const progress: AcquisitionProgress = { transferredBytes: 0 };
  await expect(acquireWithRetry(candidate, selection, await directory(), [1, 1, 2, 2], new AbortController().signal, false, progress)).rejects.toThrow('No readable GIS');
  expect(progress.transferredBytes).toBe(data.length);
  expect(progress.content).toMatchObject({ kind: 'table', status: 'identified' });
  expect(http).toHaveBeenCalledTimes(1);
});
it('does not reset the byte allowance after a transient interrupted download', async () => {
  http.mockResolvedValueOnce(response(Readable.from((async function* () { yield Buffer.alloc(5); throw new Error('Download timeout'); })()), 10))
    .mockResolvedValueOnce(response(Readable.from([Buffer.alloc(10)]), 10));
  const progress: AcquisitionProgress = { transferredBytes: 0 };
  await expect(acquireWithRetry(candidate, { ...selection, maxBytes: 12 }, await directory(), [1, 1, 2, 2], new AbortController().signal, false, progress)).rejects.toThrow('authorized byte limit');
  expect(progress.transferredBytes).toBe(5);
  expect(http).toHaveBeenCalledTimes(2);
});
