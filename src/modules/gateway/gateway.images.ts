import { badRequest, payloadTooLarge, unprocessable } from '../../core/errors.js';

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 1_500 * 1024;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;

interface EncodedImage {
  mimeType: string;
  data: string;
}

function parseDataUrl(value: string): EncodedImage | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  return match ? { mimeType: match[1]!, data: match[2]! } : null;
}

function encodedImage(block: Record<string, unknown>): EncodedImage | null {
  if (block.type === 'image') {
    const source = block.source as Record<string, unknown> | undefined;
    if (source?.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string') {
      return { mimeType: source.media_type, data: source.data };
    }
    return null;
  }
  if (block.type === 'image_url') {
    const imageUrl = block.image_url as Record<string, unknown> | undefined;
    return typeof imageUrl?.url === 'string' ? parseDataUrl(imageUrl.url) : null;
  }
  return null;
}

function imageBlocks(content: unknown): Record<string, unknown>[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): Record<string, unknown>[] => {
    if (!block || typeof block !== 'object') return [];
    const value = block as Record<string, unknown>;
    if (value.type === 'image' || value.type === 'image_url') return [value];
    // Tool arguments and JSON results are data, never provider content blocks.
    return value.type === 'tool_result' ? imageBlocks(value.content) : [];
  });
}

function rejectRemoteImage(block: Record<string, unknown>): void {
  const source = block.source as Record<string, unknown> | undefined;
  const imageUrl = block.image_url as Record<string, unknown> | undefined;
  const url = block.type === 'image' ? source?.url : imageUrl?.url;
  if (source?.type === 'url' || (typeof url === 'string' && !url.startsWith('data:'))) {
    throw badRequest('Remote image references are not allowed; send normalized base64 images', 'remote_content_not_allowed');
  }
}

function decodedLength(data: string): number {
  if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw unprocessable('Image data must be valid normalized base64', 'image_base64_invalid');
  }
  const decoded = Buffer.from(data, 'base64');
  const normalizedInput = data.replace(/=+$/, '');
  const normalizedOutput = decoded.toString('base64').replace(/=+$/, '');
  if (normalizedInput !== normalizedOutput) {
    throw unprocessable('Image data must be valid normalized base64', 'image_base64_invalid');
  }
  return decoded.length;
}

export function validateGatewayImages(messages: unknown): void {
  const blocks = Array.isArray(messages)
    ? messages.flatMap((message) => imageBlocks(message?.content))
    : [];
  if (blocks.length > MAX_IMAGES) {
    throw payloadTooLarge(`A request can contain at most ${MAX_IMAGES} images`, 'too_many_images');
  }
  let totalBytes = 0;
  for (const block of blocks) {
    rejectRemoteImage(block);
    const image = encodedImage(block);
    if (!image || !ALLOWED_MIME.has(image.mimeType)) {
      throw unprocessable('Images must be normalized JPEG, PNG, or WebP base64', 'image_mime_invalid');
    }
    const size = decodedLength(image.data);
    if (size > MAX_IMAGE_BYTES) {
      throw payloadTooLarge('Each image must be at most 1.5 MiB', 'image_too_large');
    }
    totalBytes += size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw payloadTooLarge('Combined image data must be at most 5 MiB', 'images_too_large');
  }
}
