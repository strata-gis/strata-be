import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { badRequest, conflict, isAppError, notFound } from '../../core/errors.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { drawingDownloadFormat } from './drawings.license.js';
import { countPdfPages } from './drawings.pages.js';
import type { DrawingConverter } from './drawings.pipeline.js';
import type { DrawingRecord, DrawingsRepository } from './drawings.repository.js';
import type { DrawingObjectStore } from './drawings.storage.js';

const execFileAsync = promisify(execFile);
const PDF_CONTENT_TYPE = 'application/pdf';

export interface DrawingLimits {
  maxBytes: number;
  maxPages: number;
  retentionSeconds: number;
  vectorCreditsPerPage: number;
  rasterCreditsPerPage: number;
  dwgConverter?: string;
}

function cleanFilename(name: string): string {
  const base = name.split(/[/\\]/).pop()?.trim() ?? '';
  if (!base.toLowerCase().endsWith('.pdf') || base.length > 180 || base.includes('\0')) {
    throw badRequest('A PDF filename is required', 'drawing_filename_invalid');
  }
  return base;
}

function hashHex(contentHash: string): string {
  const match = /^sha256:([a-f0-9]{64})$/i.exec(contentHash.trim());
  if (!match?.[1]) throw badRequest('contentHash must be sha256:<64 hex chars>', 'drawing_hash_invalid');
  return match[1].toLowerCase();
}

function publicStatus(status: DrawingRecord['status']): 'pending_upload' | 'queued' | 'running' | 'done' | 'failed' {
  return status.toLowerCase() as 'pending_upload' | 'queued' | 'running' | 'done' | 'failed';
}

function publicKind(kind: DrawingRecord['kind']): 'unknown' | 'vector' | 'raster' {
  return kind.toLowerCase() as 'unknown' | 'vector' | 'raster';
}

function siblingKey(inputKey: string, name: string): string {
  return inputKey.replace(/source\.pdf$/, name);
}

async function convertDxfToDwg(dxf: Buffer, command: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'strata-dwg-'));
  try {
    const input = join(dir, 'drawing.dxf');
    const output = join(dir, 'drawing.dwg');
    await writeFile(input, dxf);
    await execFileAsync(command, [input, output], { timeout: 120_000 });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function createDrawingsService(deps: {
  repo: DrawingsRepository;
  storage: DrawingObjectStore;
  taskQueue: TaskQueue;
  creditsService: Pick<CreditsService, 'resolveAccountId' | 'hold' | 'settle' | 'release'>;
  authorizeWorkspace: WorkspaceAuthorizer;
  converter: DrawingConverter;
  limits: DrawingLimits;
}) {
  const { repo, storage, taskQueue, creditsService, authorizeWorkspace, converter, limits } = deps;
  const downloadFormat = drawingDownloadFormat(limits.dwgConverter);

  async function view(row: DrawingRecord) {
    const ready = row.status === 'DONE' && row.expiresAt !== null && row.expiresAt.getTime() > Date.now();
    const sign = async (key: string | null) => (ready && key ? (await storage.signDownload({ key })).url : null);
    return {
      id: row.id,
      filename: row.filename,
      status: publicStatus(row.status),
      kind: publicKind(row.kind),
      pageCount: row.pageCount,
      entityCount: row.entityCount,
      error: row.error,
      downloadFormat: (row.downloadFormat === 'dwg' ? 'dwg' : 'dxf') as 'dxf' | 'dwg',
      pagePreviewUrl: await sign(row.pagePreviewKey),
      drawingPreviewUrl: await sign(row.drawingPreviewKey),
      downloadUrl: await sign(row.outputKey),
      createdAt: row.createdAt.toISOString(),
    };
  }

  return {
    async create(user: UserContext, workspaceId: string, input: { filename: string; sizeBytes: number; contentHash: string }) {
      await authorizeWorkspace(user, workspaceId, 'write');
      if (input.sizeBytes > limits.maxBytes) {
        throw badRequest('PDF exceeds 50 MB', 'drawing_too_large');
      }
      const filename = cleanFilename(input.filename);
      const sha256 = hashHex(input.contentHash);
      const inputKey = `drawings/${workspaceId}/${randomUUID()}/source.pdf`;
      const row = await repo.create({
        workspaceId,
        userId: user.id,
        filename,
        inputKey,
        inputBytes: input.sizeBytes,
        inputSha256: sha256,
      });
      const upload = await storage.signUpload({
        key: inputKey,
        contentType: PDF_CONTENT_TYPE,
        maxBytes: input.sizeBytes,
      });
      return { id: row.id, filename: row.filename, status: publicStatus(row.status), upload };
    },

    async list(user: UserContext, workspaceId: string) {
      await authorizeWorkspace(user, workspaceId, 'read');
      const rows = await repo.listForWorkspace(workspaceId);
      const now = Date.now();
      for (const row of rows) {
        if (row.status === 'DONE' && row.expiresAt && row.expiresAt.getTime() <= now && row.outputKey) {
          await Promise.all([
            storage.deleteObject(row.inputKey),
            storage.deleteObject(row.outputKey),
            row.pagePreviewKey ? storage.deleteObject(row.pagePreviewKey) : Promise.resolve(),
            row.drawingPreviewKey ? storage.deleteObject(row.drawingPreviewKey) : Promise.resolve(),
          ]);
          const cleared = await repo.forgetObjects(row.id);
          row.outputKey = cleared.outputKey;
          row.pagePreviewKey = cleared.pagePreviewKey;
          row.drawingPreviewKey = cleared.drawingPreviewKey;
        }
      }
      return { items: await Promise.all(rows.map((row) => view(row))) };
    },

    async complete(user: UserContext, workspaceId: string, drawingId: string) {
      await authorizeWorkspace(user, workspaceId, 'write');
      const row = await repo.findInWorkspace(workspaceId, drawingId);
      if (!row) throw notFound('Drawing not found', 'drawing_not_found');
      if (row.status === 'QUEUED' || row.status === 'RUNNING' || row.status === 'DONE') {
        return { id: row.id, status: publicStatus(row.status) };
      }
      if (row.status !== 'PENDING_UPLOAD') {
        throw conflict('Drawing can no longer be queued', 'drawing_not_pending');
      }
      const inspected = await storage.inspectObject(row.inputKey, limits.maxBytes);
      if (!inspected.exists) throw badRequest('No uploaded PDF found', 'upload_not_found');
      if (inspected.sizeBytes !== row.inputBytes) {
        throw badRequest('Uploaded PDF size does not match', 'upload_size_mismatch');
      }
      if (inspected.sha256 !== row.inputSha256) {
        throw badRequest('Uploaded PDF hash does not match', 'upload_hash_mismatch');
      }
      const pdf = await storage.readObject(row.inputKey);
      if (!pdf) throw badRequest('No uploaded PDF found', 'upload_not_found');
      const pages = countPdfPages(pdf);
      if (pages < 1) throw badRequest('File is not a readable PDF', 'pdf_invalid');
      if (pages > limits.maxPages) throw badRequest(`PDF has more than ${limits.maxPages} pages`, 'pdf_too_many_pages');

      const accountId = await creditsService.resolveAccountId(user.id);
      const holdId = await creditsService.hold(accountId, pages * limits.rasterCreditsPerPage, {
        refType: 'drawing_conversion',
        refId: row.id,
      });
      try {
        const marked = await repo.markQueued(row.id, { pageCount: pages, creditHoldId: holdId });
        if (marked.count === 0) {
          await creditsService.release(holdId);
          const current = await repo.findInWorkspace(workspaceId, drawingId);
          return { id: row.id, status: publicStatus(current?.status ?? row.status) };
        }
        await taskQueue.enqueue({
          kind: 'drawing-convert',
          payload: { drawingId: row.id },
          taskId: `drawing-convert-${row.id}`,
        });
      } catch (error) {
        await creditsService.release(holdId);
        await repo.markFailed(row.id, 'Could not queue conversion');
        throw error;
      }
      return { id: row.id, status: 'queued' as const };
    },

    async processConvert(task: { drawingId: string }) {
      const claimed = await repo.claimRunning(task.drawingId);
      if (claimed.count === 0) return;
      const current = await repo.findById(task.drawingId);
      if (!current) return;
      try {
        const pdf = await storage.readObject(current.inputKey);
        if (!pdf) throw badRequest('Uploaded PDF disappeared', 'upload_not_found');
        const converted = await converter.convert(pdf);
        const format = downloadFormat;
        const output = format === 'dwg' && limits.dwgConverter
          ? await convertDxfToDwg(converted.dxf, limits.dwgConverter)
          : converted.dxf;
        const outputKey = siblingKey(current.inputKey, format === 'dwg' ? 'drawing.dwg' : 'drawing.dxf');
        const pagePreviewKey = siblingKey(current.inputKey, 'page.png');
        const drawingPreviewKey = siblingKey(current.inputKey, 'drawing.png');
        await storage.writeObject(outputKey, output, format === 'dwg' ? 'application/acad' : 'application/dxf');
        await storage.writeObject(pagePreviewKey, converted.pagePreview, 'image/png');
        await storage.writeObject(drawingPreviewKey, converted.drawingPreview, 'image/png');
        const pages = Math.max(1, converted.pages);
        const rate = converted.kind === 'raster' ? limits.rasterCreditsPerPage : limits.vectorCreditsPerPage;
        if (current.creditHoldId) await creditsService.settle(current.creditHoldId, pages * rate);
        await repo.markDone(current.id, {
          kind: converted.kind === 'raster' ? 'RASTER' : 'VECTOR',
          pageCount: pages,
          entityCount: converted.entityCount,
          outputKey,
          pagePreviewKey,
          drawingPreviewKey,
          downloadFormat: format,
          expiresAt: new Date(Date.now() + limits.retentionSeconds * 1000),
        });
      } catch (error) {
        if (current.creditHoldId) await creditsService.release(current.creditHoldId);
        const message = isAppError(error) ? error.message : 'Conversion failed';
        await repo.markFailed(current.id, message);
      }
    },
  };
}

export type DrawingsService = ReturnType<typeof createDrawingsService>;
