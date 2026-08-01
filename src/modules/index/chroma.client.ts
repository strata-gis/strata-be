import { ChromaClient } from 'chromadb';
import { serviceUnavailable } from '../../core/errors.js';
import type { AppConfig } from '../../core/config.js';

export interface ChromaFailure extends Error {
  readonly isChromaFailure: true;
  readonly cause?: unknown;
}

export function createChromaFailure(cause: unknown): ChromaFailure {
  const error = new Error('Chroma is unavailable') as ChromaFailure;
  return Object.assign(error, { isChromaFailure: true as const, cause, name: 'ChromaFailure' });
}

export function isChromaFailure(error: unknown): error is ChromaFailure {
  return typeof error === 'object' && error !== null && (error as { isChromaFailure?: unknown }).isChromaFailure === true;
}

export function asChromaUnavailable(error: unknown): never {
  if (isChromaFailure(error)) throw serviceUnavailable('Knowledge index is temporarily unavailable', 'chroma_unavailable');
  throw error;
}

export function createChromaClient(config: Pick<AppConfig, 'CHROMA_URL' | 'CHROMA_AUTH_TOKEN'>): ChromaClient {
  const url = new URL(config.CHROMA_URL);
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  return new ChromaClient({
    host: url.hostname,
    port,
    ssl: url.protocol === 'https:',
    headers: config.CHROMA_AUTH_TOKEN ? { 'x-chroma-token': config.CHROMA_AUTH_TOKEN } : undefined,
  });
}

export async function checkChroma(client: ChromaClient): Promise<boolean> {
  try {
    await client.heartbeat();
    return true;
  } catch {
    return false;
  }
}
