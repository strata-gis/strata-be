import { createAppError } from '../../core/errors.js';
import { hasForbiddenGisContent } from '../../core/privacy.js';

const INLINE_OUTPUT_LIMIT_BYTES = 8 * 1024;

/** Job rows, inline operation outputs and events carry metadata only (CLAUDE.md privacy rule). */
export function assertMetadataOnly(value: unknown, where: string): void {
  if (hasForbiddenGisContent(value)) {
    throw createAppError({
      code: 'agent_job_privacy_violation',
      statusCode: 500,
      message: `Agent job ${where} must not contain geometry, coordinates or model text`,
    });
  }
}

/** Large, GIS-bearing or model-written outputs go to an artifact; the database keeps path and hash. */
export function shouldSpill(value: unknown, kind: string): boolean {
  if (kind === 'llm') return true;
  if (hasForbiddenGisContent(value)) return true;
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8') > INLINE_OUTPUT_LIMIT_BYTES;
}
