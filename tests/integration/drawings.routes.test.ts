import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { DrawingConverter } from '../../src/modules/drawings/drawings.pipeline.js';
import { createLocalDrawingObjectStore } from '../../src/modules/drawings/drawings.storage.js';

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<<>>\n%%EOF\n',
);

const converter: DrawingConverter = {
  async convert() {
    return {
      kind: 'vector',
      pages: 1,
      entityCount: 4,
      dxf: Buffer.from('0\nSECTION\n2\nENTITIES\n0\nEOF\n'),
      dwf: Buffer.from('(DWF V06.00)'),
      pagePreview: Buffer.from('page-png'),
      drawingPreview: Buffer.from('drawing-png'),
    };
  },
};

let app: FastifyInstance;
let prisma: Database;
let storage: ReturnType<typeof createLocalDrawingObjectStore>;
let taskSecret = '';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const digest = (content: Buffer) => `sha256:${createHash('sha256').update(content).digest('hex')}`;

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  storage = createLocalDrawingObjectStore(config);
  taskSecret = config.TASK_HANDLER_SECRET;
  app = await createApp({ config, prisma, drawingObjectStore: storage, drawingConverter: converter });
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('workspace drawing folders', () => {
  it('creates a folder, converts a PDF to DXF and returns both previews', async () => {
    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: 'studio@example.com', password: 'supersecret123' },
    });
    expect(registered.statusCode).toBe(201);
    const token = registered.json().accessToken as string;

    const folder = await app.inject({
      method: 'POST',
      url: '/v1/workspaces',
      headers: auth(token),
      payload: { name: 'Pratica Rossi', fingerprint: 'dwg:rossi' },
    });
    expect(folder.statusCode).toBe(200);
    const workspaceId = folder.json().id as string;

    const created = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/drawings`,
      headers: auth(token),
      payload: { filename: 'piano-terra.pdf', sizeBytes: PDF.length, contentHash: digest(PDF) },
    });
    expect(created.statusCode).toBe(201);
    const drawingId = created.json().id as string;
    const row = await prisma.drawingConversion.findUniqueOrThrow({ where: { id: drawingId } });
    await storage.putForTest(row.inputKey, PDF);

    const queued = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/drawings/${drawingId}/complete`,
      headers: auth(token),
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json().status).toBe('queued');

    const task = await app.inject({
      method: 'POST',
      url: '/internal/tasks/drawing-convert',
      headers: { 'x-strata-task-secret': taskSecret },
      payload: { drawingId },
    });
    expect(task.statusCode).toBe(200);

    const listed = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}/drawings`,
      headers: auth(token),
    });
    expect(listed.statusCode).toBe(200);
    const item = listed.json().items[0];
    expect(item).toMatchObject({
      filename: 'piano-terra.pdf',
      status: 'done',
      kind: 'vector',
      downloadFormat: 'dwf',
    });
    expect(item.downloadUrl).toContain('drawing.dwf');
    const one = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}/drawings/${item.id}`,
      headers: auth(token),
    });
    expect(one.statusCode).toBe(200);
    expect(one.json().downloadFormat).toBe('dwf');
    expect(item.pagePreviewUrl).toContain('page.png');
    expect(item.drawingPreviewUrl).toContain('drawing.png');
  });
});
