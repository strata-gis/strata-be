import type { DrawingConversion, DrawingKind } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export type DrawingRecord = DrawingConversion;

export function createDrawingsRepository(prisma: Database) {
  return {
    create(input: {
      workspaceId: string;
      userId: string;
      filename: string;
      inputKey: string;
      inputBytes: number;
      inputSha256: string;
    }): Promise<DrawingRecord> {
      return prisma.drawingConversion.create({ data: input });
    },

    findById(id: string): Promise<DrawingRecord | null> {
      return prisma.drawingConversion.findUnique({ where: { id } });
    },

    findInWorkspace(workspaceId: string, id: string): Promise<DrawingRecord | null> {
      return prisma.drawingConversion.findFirst({ where: { id, workspaceId } });
    },

    listForWorkspace(workspaceId: string): Promise<DrawingRecord[]> {
      return prisma.drawingConversion.findMany({
        where: { workspaceId },
        orderBy: { createdAt: 'desc' },
      });
    },

    markQueued(id: string, input: { pageCount: number; creditHoldId: string }) {
      return prisma.drawingConversion.updateMany({
        where: { id, status: 'PENDING_UPLOAD' },
        data: { status: 'QUEUED', pageCount: input.pageCount, creditHoldId: input.creditHoldId, error: null },
      });
    },

    claimRunning(id: string) {
      return prisma.drawingConversion.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
    },

    markDone(id: string, input: {
      kind: DrawingKind;
      pageCount: number;
      entityCount: number;
      outputKey: string;
      pagePreviewKey: string;
      drawingPreviewKey: string;
      downloadFormat: string;
      expiresAt: Date;
    }): Promise<DrawingRecord> {
      return prisma.drawingConversion.update({
        where: { id },
        data: { status: 'DONE', finishedAt: new Date(), error: null, ...input },
      });
    },

    markFailed(id: string, error: string): Promise<DrawingRecord> {
      return prisma.drawingConversion.update({
        where: { id },
        data: { status: 'FAILED', error, finishedAt: new Date() },
      });
    },

    forgetObjects(id: string) {
      return prisma.drawingConversion.update({
        where: { id },
        data: { outputKey: null, pagePreviewKey: null, drawingPreviewKey: null },
      });
    },
  };
}

export type DrawingsRepository = ReturnType<typeof createDrawingsRepository>;
