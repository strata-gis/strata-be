import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStoreZip } from '../../src/core/zip.js';
import { expandCheckedZip, safeArchiveName, writeCheckedKit } from '../../src/modules/discovery/discovery.zip.js';
const temporary: string[] = [];
async function scratch() { const path = await mkdtemp(join(tmpdir(), 'strata-zip-test-')); temporary.push(path); return path; }
afterEach(async () => { for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }); });
describe('bounded ZIP IO', () => {
  it('rejects traversal, absolute paths, alternate separators and drive paths', () => {
    for (const name of ['../outside', '/absolute', 'c:/drive', 'folder/../escape', 'folder\\escape', 'folder./data', 'a\0b']) expect(() => safeArchiveName(name)).toThrow();
  });
  it('checks actual CRC and expanded size instead of trusting the central directory', async () => {
    const root = await scratch();
    const archive = createStoreZip([{ name: 'test.txt', data: Buffer.from('synthetic content') }]);
    await writeFile(join(root, 'valid.zip'), archive);
    expect((await expandCheckedZip(join(root, 'valid.zip'), join(root, 'valid')))[0]?.sha256).toMatch(/^[0-9a-f]{64}$/u);
    await expect(expandCheckedZip(join(root, 'valid.zip'), join(root, 'too-small'), 4)).rejects.toThrow(/limit/u);
    archive[38] = archive[38]! ^ 1;
    await writeFile(join(root, 'corrupt.zip'), archive);
    await expect(expandCheckedZip(join(root, 'corrupt.zip'), join(root, 'corrupt'))).rejects.toThrow(/CRC/u);
  });
  it('rejects case-insensitive duplicate paths and counts ZIP overhead in the kit limit', async () => {
    const root = await scratch();
    await writeFile(join(root, 'duplicate.zip'), createStoreZip([{ name: 'data.txt', data: Buffer.from('a') }, { name: 'DATA.txt', data: Buffer.from('b') }]));
    await expect(expandCheckedZip(join(root, 'duplicate.zip'), join(root, 'files'))).rejects.toThrow(/Duplicate/u);
    await expect(writeCheckedKit(join(root, 'kit.zip'), [{ name: 'large.bin', path: 'unused', sizeBytes: 2_147_483_648 }], {})).rejects.toThrow(/overhead/u);
  });
});
