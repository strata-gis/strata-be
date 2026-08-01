import { createHash } from 'node:crypto';
import { unprocessable } from '../../core/errors.js';

const MAX_TEXT_BYTES = 1024 * 1024;
const CHUNK_SIZE = 1800;
const FORBIDDEN_KEYS = new Set(['geometry', 'coordinates', 'datasourceUri', 'datasourceURI', 'wkt']);

export interface NormalizedChunk {
  chunkIndex: number;
  text: string;
  contentHash: string;
  layerId?: string;
}

export interface NormalizedFile {
  title: string;
  path?: string;
  mimeType: string;
  sourceType: string;
  contentHash: string;
  chunks: NormalizedChunk[];
  chatSessionId?: string;
  chatMessageId?: string;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hasForbiddenPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenPayload);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_KEYS.has(key) || hasForbiddenPayload(child));
}

function assertSafePath(path?: string): void {
  if (!path) return;
  const normalized = path.replaceAll('\\', '/');
  if (/^(?:\/|[a-z]:\/|\/\/|[a-z][a-z0-9+.-]*:)/i.test(normalized) || normalized.split('/').includes('..')) {
    throw unprocessable('Absolute paths, traversal, and datasource URIs are not accepted', 'index_path_forbidden');
  }
}

function assertText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw unprocessable('Extracted text is required', 'index_text_required');
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_TEXT_BYTES) {
    throw unprocessable('Extracted text exceeds the 1 MiB limit', 'index_text_too_large');
  }
  return trimmed;
}

function chunksFor(text: string, layerId?: string): NormalizedChunk[] {
  const contentHash = sha256(text);
  const chunks: NormalizedChunk[] = [];
  for (let offset = 0; offset < text.length; offset += CHUNK_SIZE) {
    chunks.push({
      chunkIndex: chunks.length,
      text: text.slice(offset, offset + CHUNK_SIZE),
      contentHash,
      layerId,
    });
  }
  return chunks;
}

export function requireContentOptIn(value: boolean | undefined): void {
  if (value !== true) {
    throw unprocessable('Explicit content opt-in is required for each ingest', 'content_opt_in_required');
  }
}

export function normalizeFileInput(input: {
  title: string;
  path?: string;
  mimeType: string;
  sourceType: string;
  text: string;
  chatSessionId?: string;
  chatMessageId?: string;
}): NormalizedFile {
  if (hasForbiddenPayload(input)) {
    throw unprocessable('Geometry, coordinates, WKT, and datasource URIs are not accepted', 'index_payload_forbidden');
  }
  assertSafePath(input.path);
  const text = assertText(input.text);
  return {
    title: input.title.trim(),
    path: input.path,
    mimeType: input.mimeType.trim(),
    sourceType: input.sourceType.trim(),
    contentHash: sha256(text),
    chunks: chunksFor(text),
    chatSessionId: input.chatSessionId,
    chatMessageId: input.chatMessageId,
  };
}

export function normalizeContextItems(items: Array<Record<string, unknown>>): NormalizedFile[] {
  if (items.some(hasForbiddenPayload)) {
    throw unprocessable('Geometry, coordinates, WKT, and datasource URIs are not accepted', 'index_payload_forbidden');
  }
  return items.map((item, index) => {
    const text = String(item.text ?? item.ocrText ?? item.caption ?? '');
    const sourceType = String(item.sourceType ?? 'file');
    return normalizeFileInput({
      title: String(item.title ?? item.path ?? `${sourceType}-${index + 1}`),
      path: item.path ? String(item.path) : undefined,
      mimeType: String(item.mimeType ?? 'text/plain'),
      sourceType,
      text,
    });
  });
}

export function normalizeLegacyChunks(chunks: Array<Record<string, unknown>>): NormalizedFile {
  if (chunks.some(hasForbiddenPayload)) {
    throw unprocessable('Geometry, coordinates, WKT, and datasource URIs are not accepted', 'index_payload_forbidden');
  }
  const text = assertText(chunks.map((chunk) => String(chunk.text ?? '')).join('\n'));
  const first = chunks[0] ?? {};
  const path = first.path ? String(first.path) : undefined;
  assertSafePath(path);
  return {
    title: String(first.title ?? path ?? 'Legacy indexed content'),
    path,
    mimeType: String(first.mimeType ?? 'text/plain'),
    sourceType: String(first.sourceType ?? 'file'),
    contentHash: sha256(text),
    chunks: chunksFor(text, first.layerId ? String(first.layerId) : undefined),
  };
}
