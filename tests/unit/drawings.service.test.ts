import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { notFound } from '../../src/core/errors.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';
import { drawingDownloadFormat } from '../../src/modules/drawings/drawings.license.js';
import { countPdfPages } from '../../src/modules/drawings/drawings.pages.js';
import { decodeDrawingBundle, type DrawingConverter } from '../../src/modules/drawings/drawings.pipeline.js';
import type { DrawingRecord, DrawingsRepository } from '../../src/modules/drawings/drawings.repository.js';
import { createDrawingsService } from '../../src/modules/drawings/drawings.service.js';
import type { DrawingObjectStore } from '../../src/modules/drawings/drawings.storage.js';
import type { TaskQueue } from '../../src/core/tasks.js';
import { compressedObjectStreamPdf } from './drawings.pdf-fixture.js';

const USER = { id: 'user_1', email: 'studio@example.com', role: 'USER', tier: 'PRO' } as UserContext;
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<<>>\n%%EOF\n',
);

function digest(content: Buffer): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function memoryStore(): DrawingObjectStore & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    async signUpload({ key, contentType }) {
      return { url: `https://local-storage.test/${key}`, method: 'PUT', headers: { 'content-type': contentType }, expiresAt: new Date().toISOString() };
    },
    async signDownload({ key }) {
      return { url: `https://local-storage.test/${key}?download=1`, expiresAt: new Date().toISOString() };
    },
    async inspectObject(key, maxBytes) {
      const content = objects.get(key);
      if (!content) return { exists: false, sizeBytes: 0 };
      if (content.length > maxBytes) return { exists: true, sizeBytes: content.length };
      return { exists: true, sizeBytes: content.length, sha256: createHash('sha256').update(content).digest('hex') };
    },
    async readObject(key) {
      return objects.get(key) ?? null;
    },
    async writeObject(key, body) {
      objects.set(key, body);
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
}

function memoryRepo() {
  const rows = new Map<string, DrawingRecord>();
  let sequence = 0;
  const repo: DrawingsRepository = {
    async create(input) {
      const now = new Date();
      const row: DrawingRecord = {
        id: `drw_${++sequence}`,
        workspaceId: input.workspaceId,
        userId: input.userId,
        filename: input.filename,
        status: 'PENDING_UPLOAD',
        kind: 'UNKNOWN',
        pageCount: 0,
        error: null,
        inputKey: input.inputKey,
        inputBytes: input.inputBytes,
        inputSha256: input.inputSha256,
        outputKey: null,
        pagePreviewKey: null,
        drawingPreviewKey: null,
        downloadFormat: 'dxf',
        entityCount: 0,
        creditHoldId: null,
        expiresAt: null,
        startedAt: null,
        finishedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      rows.set(row.id, row);
      return row;
    },
    async findById(id) {
      return rows.get(id) ?? null;
    },
    async findInWorkspace(workspaceId, id) {
      const row = rows.get(id);
      return row && row.workspaceId === workspaceId ? row : null;
    },
    async listForWorkspace(workspaceId) {
      return [...rows.values()].filter((row) => row.workspaceId === workspaceId);
    },
    async markQueued(id, input) {
      const row = rows.get(id);
      if (!row || row.status !== 'PENDING_UPLOAD') return { count: 0 };
      row.status = 'QUEUED';
      row.pageCount = input.pageCount;
      row.creditHoldId = input.creditHoldId;
      return { count: 1 };
    },
    async claimRunning(id) {
      const row = rows.get(id);
      if (!row || row.status !== 'QUEUED') return { count: 0 };
      row.status = 'RUNNING';
      row.startedAt = new Date();
      return { count: 1 };
    },
    async markDone(id, input) {
      const row = rows.get(id)!;
      Object.assign(row, input, { status: 'DONE', finishedAt: new Date(), error: null });
      return row;
    },
    async markFailed(id, error) {
      const row = rows.get(id)!;
      row.status = 'FAILED';
      row.error = error;
      row.finishedAt = new Date();
      return row;
    },
    async forgetObjects(id) {
      const row = rows.get(id)!;
      row.outputKey = null;
      row.pagePreviewKey = null;
      row.drawingPreviewKey = null;
      return row;
    },
  };
  return { repo, rows };
}

function harness(converter: DrawingConverter, dwgConverter?: string) {
  const storage = memoryStore();
  const { repo, rows } = memoryRepo();
  const queued: Array<{ kind: string; payload: { drawingId: string } }> = [];
  const holds: Array<{ id: string; amount: number; status: string; settled?: number }> = [];
  const taskQueue: TaskQueue = {
    async enqueue(input) {
      queued.push(input as { kind: string; payload: { drawingId: string } });
    },
  };
  const service = createDrawingsService({
    repo,
    storage,
    taskQueue,
    converter,
    authorizeWorkspace: async (user, workspaceId) => {
      if (workspaceId !== 'ws_1') throw notFound('Workspace not found', 'workspace_not_found');
      return { workspace: { id: workspaceId }, role: user.id === USER.id ? 'owner' : 'viewer' } as never;
    },
    creditsService: {
      async resolveAccountId() {
        return 'acct_1';
      },
      async hold(_accountId, amount) {
        const id = `hold_${holds.length + 1}`;
        holds.push({ id, amount, status: 'OPEN' });
        return id;
      },
      async settle(id, actual) {
        const hold = holds.find((item) => item.id === id)!;
        hold.status = 'SETTLED';
        hold.settled = actual;
      },
      async release(id) {
        const hold = holds.find((item) => item.id === id)!;
        hold.status = 'RELEASED';
      },
    },
    limits: {
      maxBytes: 50 * 1024 * 1024,
      maxPages: 20,
      retentionSeconds: 7 * 24 * 60 * 60,
      vectorCreditsPerPage: 1,
      rasterCreditsPerPage: 3,
      dwgConverter,
    },
  });
  return { service, storage, rows, queued, holds };
}

describe('drawing download license', () => {
  it('serves DXF until a licensed converter command is configured', () => {
    expect(drawingDownloadFormat(undefined)).toBe('dxf');
    expect(drawingDownloadFormat('  ')).toBe('dxf');
    expect(drawingDownloadFormat('/opt/aspose/convert')).toBe('dwg');
  });
});

describe('pdf page count', () => {
  it('counts page objects and rejects non-pdf bytes', () => {
    expect(countPdfPages(PDF)).toBe(1);
    expect(countPdfPages(Buffer.from('not a pdf'))).toBe(0);
  });

  it('counts pages stored only in a compressed PDF 1.7 object stream', () => {
    const compressed = compressedObjectStreamPdf(2);
    expect(compressed.includes('/Type/Page')).toBe(false);
    expect(countPdfPages(compressed)).toBe(2);
  });
});

describe('drawing worker bundle', () => {
  it('splits the header from the dxf and the two previews', () => {
    const dxf = Buffer.from('DXF');
    const page = Buffer.from('PAGE');
    const drawing = Buffer.from('DRAW');
    const dwf = Buffer.from('DWF');
    const header = Buffer.from(`${JSON.stringify({
      kind: 'raster',
      pages: 2,
      entityCount: 4,
      lengths: [dxf.length, page.length, drawing.length, dwf.length],
    })}\n`);
    const decoded = decodeDrawingBundle(Buffer.concat([header, dxf, page, drawing, dwf]));
    expect(decoded).toMatchObject({ kind: 'raster', pages: 2, entityCount: 4 });
    expect(decoded.dxf).toEqual(dxf);
    expect(decoded.dwf).toEqual(dwf);
    expect(decoded.pagePreview).toEqual(page);
    expect(decoded.drawingPreview).toEqual(drawing);
  });
});

describe('drawings service', () => {
  it('queues a verified PDF and stores a DXF with both previews', async () => {
    const converter: DrawingConverter = {
      async convert() {
        return {
          kind: 'vector',
          pages: 1,
          entityCount: 6,
          dxf: Buffer.from('0\nSECTION\n'),
          dwf: Buffer.from('(DWF V06.00)sheet'),
          pagePreview: Buffer.from('page'),
          drawingPreview: Buffer.from('drawing'),
        };
      },
    };
    const { service, storage, rows, queued, holds } = harness(converter);
    const created = await service.create(USER, 'ws_1', {
      filename: 'piano terra.pdf',
      sizeBytes: PDF.length,
      contentHash: digest(PDF),
    });
    const row = rows.get(created.id)!;
    storage.objects.set(row.inputKey, PDF);

    const queuedRow = await service.complete(USER, 'ws_1', created.id);
    expect(queuedRow.status).toBe('queued');
    expect(queued[0]).toMatchObject({ kind: 'drawing-convert', payload: { drawingId: created.id }, taskId: `drawing-convert-${created.id}` });
    expect(holds[0]).toMatchObject({ amount: 3, status: 'OPEN' });

    await service.processConvert({ drawingId: created.id });
    expect(holds[0]).toMatchObject({ status: 'SETTLED', settled: 1 });
    const done = rows.get(created.id)!;
    expect(done.status).toBe('DONE');
    expect(done.downloadFormat).toBe('dwf');
    expect(done.kind).toBe('VECTOR');
    expect(storage.objects.get(done.outputKey!)?.toString()).toContain('(DWF V06.00)');
    expect(storage.objects.get(done.pagePreviewKey!)).toEqual(Buffer.from('page'));
    expect(storage.objects.get(done.drawingPreviewKey!)).toEqual(Buffer.from('drawing'));

    const listed = await service.list(USER, 'ws_1');
    expect(listed.items[0]).toMatchObject({
      filename: 'piano terra.pdf',
      status: 'done',
      downloadFormat: 'dwf',
    });
    expect(listed.items[0]?.downloadUrl).toContain('drawing.dwf');
    expect(listed.items[0]?.pagePreviewUrl).toContain('page.png');
    expect(listed.items[0]?.drawingPreviewUrl).toContain('drawing.png');
  });

  it('charges the raster rate and publishes DWF without a licensed DWG converter', async () => {
    const converter: DrawingConverter = {
      async convert() {
        return { kind: 'raster', pages: 1, entityCount: 12, dxf: Buffer.from('dxf'), dwf: Buffer.from('dwf'), pagePreview: Buffer.from('p'), drawingPreview: Buffer.from('d') };
      },
    };
    const { service, storage, rows, holds } = harness(converter, '/usr/bin/true');
    const created = await service.create(USER, 'ws_1', {
      filename: 'scan.pdf',
      sizeBytes: PDF.length,
      contentHash: digest(PDF),
    });
    storage.objects.set(rows.get(created.id)!.inputKey, PDF);
    await service.complete(USER, 'ws_1', created.id);
    await service.processConvert({ drawingId: created.id });
    expect(rows.get(created.id)?.status).toBe('DONE');
    expect(rows.get(created.id)?.downloadFormat).toBe('dwf');
    expect(holds[0]?.status).toBe('SETTLED');
    const sheet = await service.get(USER, 'ws_1', created.id);
    expect(sheet.downloadUrl).toContain('drawing.dwf');
  });
});
