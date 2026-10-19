import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { badGateway } from '../../core/errors.js';

export interface DrawingConvertResult {
  kind: 'vector' | 'raster';
  pages: number;
  entityCount: number;
  dxf: Buffer;
  dwf: Buffer;
  pagePreview: Buffer;
  drawingPreview: Buffer;
}

export interface DrawingConverter {
  convert(pdf: Buffer): Promise<DrawingConvertResult>;
}

const WORKER_ROOT = fileURLToPath(new URL('../../../python/drawings', import.meta.url));
const CONVERT_TIMEOUT_MS = 10 * 60 * 1000;

interface BundleHeader {
  kind: 'vector' | 'raster';
  pages: number;
  entityCount: number;
  lengths: number[];
  error?: string;
  message?: string;
}

export function decodeDrawingBundle(payload: Buffer): DrawingConvertResult {
  const newline = payload.indexOf(0x0a);
  if (newline < 0) throw badGateway('Drawing worker returned an empty bundle', 'drawing_worker_failed');
  const header = JSON.parse(payload.subarray(0, newline).toString('utf8')) as BundleHeader;
  if (!header.lengths || header.lengths.length !== 4) {
    throw badGateway(header.message ?? 'Drawing worker bundle is incomplete', header.error ?? 'drawing_worker_failed');
  }
  let offset = newline + 1;
  const parts = header.lengths.map((length) => {
    const slice = payload.subarray(offset, offset + length);
    offset += length;
    return Buffer.from(slice);
  });
  if (offset !== payload.length) {
    throw badGateway('Drawing worker bundle length does not match', 'drawing_worker_failed');
  }
  return {
    kind: header.kind,
    pages: header.pages,
    entityCount: header.entityCount,
    dxf: parts[0]!,
    pagePreview: parts[1]!,
    drawingPreview: parts[2]!,
    dwf: parts[3]!,
  };
}

export function createPythonDrawingConverter(): DrawingConverter {
  return {
    async convert(pdf) {
      const dir = await mkdtemp(join(tmpdir(), 'strata-drawing-'));
      try {
        const input = join(dir, 'input.pdf');
        await writeFile(input, pdf);
        await runPython(input, dir);
        const summary = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')) as {
          kind: 'vector' | 'raster';
          pages: number;
          entityCount: number;
        };
        return {
          kind: summary.kind,
          pages: summary.pages,
          entityCount: summary.entityCount,
          dxf: await readFile(join(dir, 'drawing.dxf')),
          dwf: await readFile(join(dir, 'drawing.dwf')),
          pagePreview: await readFile(join(dir, 'page.png')),
          drawingPreview: await readFile(join(dir, 'drawing.png')),
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export function createHttpDrawingConverter(workerUrl: string, secret: string): DrawingConverter {
  return {
    async convert(pdf) {
      const response = await fetch(new URL('/convert', workerUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/pdf',
          'x-strata-task-secret': secret,
        },
        body: new Uint8Array(pdf),
        signal: AbortSignal.timeout(CONVERT_TIMEOUT_MS),
      });
      const payload = Buffer.from(await response.arrayBuffer());
      if (!response.ok) {
        let failure: BundleHeader = { kind: 'vector', pages: 0, entityCount: 0, lengths: [] };
        try {
          failure = JSON.parse(payload.toString('utf8')) as BundleHeader;
        } catch {
          failure = { kind: 'vector', pages: 0, entityCount: 0, lengths: [], message: payload.toString('utf8') };
        }
        throw badGateway(failure.message ?? 'Drawing worker failed', failure.error ?? 'drawing_worker_failed');
      }
      return decodeDrawingBundle(payload);
    },
  };
}

function runPython(input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-m', 'drawings', input, output], {
      cwd: WORKER_ROOT,
      env: { ...process.env, PYTHONPATH: WORKER_ROOT },
    });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(badGateway('Drawing conversion timed out', 'drawing_timeout'));
    }, CONVERT_TIMEOUT_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(badGateway(error.message, 'drawing_worker_missing'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const line = stderr.trim().split('\n').pop() ?? '';
      let parsed: { error?: string; message?: string } = {};
      try {
        parsed = JSON.parse(line) as { error?: string; message?: string };
      } catch {
        parsed = { message: line || 'Drawing conversion failed' };
      }
      reject(badGateway(parsed.message ?? 'Drawing conversion failed', parsed.error ?? 'drawing_convert_failed'));
    });
  });
}
