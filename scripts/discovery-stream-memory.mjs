// Run with: node --max-old-space-size=64 --import tsx scripts/discovery-stream-memory.mjs
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { streamToFile } from '../src/modules/discovery/discovery.streams.ts';
import { writeCheckedKit, expandCheckedZip } from '../src/modules/discovery/discovery.zip.ts';
const root = await mkdtemp(join(tmpdir(), 'strata-memory-'));
try {
  const path = join(root, 'large.bin');
  const chunk = Buffer.alloc(256 * 1024, 0x73);
  const input = Readable.from((async function* () { for (let i = 0; i < 1024; i++) yield chunk; })());
  const source = await streamToFile(input, path, 256 * 1024 ** 2);
  await writeCheckedKit(join(root, 'large.zip'), [{ name: 'large.bin', path, sizeBytes: source.sizeBytes }], { synthetic: true });
  const files = await expandCheckedZip(join(root, 'large.zip'), join(root, 'expanded'));
  assert.equal(files.find((file) => file.name === 'large.bin').sha256, source.sha256);
  const peakKiB = process.resourceUsage().maxRSS;
  assert.ok(peakKiB < 256 * 1024, `Peak resident memory ${peakKiB} KiB exceeds 256 MiB`);
  console.log(JSON.stringify({ synthetic: true, bytes: source.sizeBytes, peakResidentKiB: peakKiB, heapLimitMiB: 64 }));
} finally { await rm(root, { recursive: true, force: true }); }
