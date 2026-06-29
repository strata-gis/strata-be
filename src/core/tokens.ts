import { createHash, randomBytes } from 'node:crypto';

/**
 * Opaque token helpers. Tokens are high-entropy random strings; only their SHA-256 hash is
 * persisted (a fast hash is appropriate here — unlike passwords, there is no low-entropy input
 * to brute-force). `tokenPrefix` is a non-secret label for displaying tokens in a UI.
 */
export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Builds a prefixed API token (e.g. `strata_xxx`) and its display prefix. */
export function generateApiToken(): { token: string; tokenPrefix: string } {
  const token = `strata_${generateOpaqueToken(32)}`;
  return { token, tokenPrefix: token.slice(0, 14) };
}
