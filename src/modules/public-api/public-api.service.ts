import { notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { generateOpaqueToken, hashToken } from '../../core/tokens.js';
import type { PublicApiRepository } from './public-api.repository.js';

function toKey(row: { id: string; tokenPrefix: string; name: string | null; scopes: string[] }, token?: string) {
  return { id: row.id, token, tokenPrefix: row.tokenPrefix, name: row.name ?? undefined, scopes: row.scopes };
}

function toRun(row: { id: string; kind: string; status: string; result: unknown }) {
  return { id: row.id, kind: row.kind, status: row.status, result: row.result ?? undefined };
}

export function createPublicApiService(deps: { repo: PublicApiRepository }) {
  const { repo } = deps;
  return {
    async createKey(userId: string, input: { name?: string; scopes: string[] }) {
      const token = `strata_pk_${generateOpaqueToken(32)}`;
      const tokenPrefix = token.slice(0, 18);
      const row = await repo.createApiKey({
        userId,
        name: input.name,
        tokenHash: hashToken(token),
        tokenPrefix,
        scopes: input.scopes,
      });
      return toKey(row, token);
    },

    async listKeys(userId: string) {
      return { items: (await repo.listApiKeys(userId)).map((row) => toKey(row)) };
    },

    async createRun(userId: string, input: { kind: string; payload?: Record<string, unknown> }) {
      return toRun(await repo.createRun({ userId, kind: input.kind, payload: toJsonValue(input.payload ?? {}) }));
    },

    async getRun(userId: string, id: string) {
      const run = await repo.findRun(userId, id);
      if (!run) throw notFound('Run not found', 'run_not_found');
      return toRun(run);
    },
  };
}

export type PublicApiService = ReturnType<typeof createPublicApiService>;
