import { badRequest, forbidden, notFound, unauthorized } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { GisRunTask, TaskQueue } from '../../core/tasks.js';
import { generateOpaqueToken, hashToken } from '../../core/tokens.js';
import type { UserContext } from '../auth/auth.types.js';
import type { PublicApiRepository } from './public-api.repository.js';

const VALID_SCOPES = new Set(['gis:run', 'gis:read', 'webhook:write']);
const FORBIDDEN_PAYLOAD_KEYS = new Set(['geometry', 'coordinates', 'datasourceUri', 'datasourceURI', 'wkt']);

function toKey(row: { id: string; tokenPrefix: string; name: string | null; scopes: string[] }, token?: string) {
  return { id: row.id, token, tokenPrefix: row.tokenPrefix, name: row.name ?? undefined, scopes: row.scopes };
}

function toRun(row: { id: string; kind: string; status: string; result: unknown }) {
  return { id: row.id, kind: row.kind, status: row.status, result: row.result ?? undefined };
}

function hasForbiddenPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenPayload);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_PAYLOAD_KEYS.has(key) || hasForbiddenPayload(child));
}

function validateScopes(scopes: string[]): void {
  const invalid = scopes.filter((scope) => !VALID_SCOPES.has(scope));
  if (invalid.length > 0) {
    throw badRequest(`Invalid API key scope: ${invalid[0]}`, 'invalid_api_scope');
  }
}

function userContextFromKey(record: NonNullable<Awaited<ReturnType<PublicApiRepository['findApiKeyByHash']>>>): UserContext {
  return {
    id: record.user.id,
    email: record.user.email,
    tier: record.user.account?.tier ?? 'FREE',
    status: record.user.status,
    role: record.user.role,
  };
}

export function createPublicApiService(deps: { repo: PublicApiRepository; taskQueue: TaskQueue }) {
  const { repo, taskQueue } = deps;

  async function enqueueRun(runId: string, scheduleAt?: string): Promise<void> {
    await taskQueue.enqueue({
      kind: 'gis-run',
      taskId: `gis-run-${runId}`,
      scheduleAt: scheduleAt ? new Date(scheduleAt) : undefined,
      payload: { runId },
    });
  }

  return {
    async createKey(userId: string, input: { name?: string; scopes: string[] }) {
      validateScopes(input.scopes);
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

    async revokeKey(userId: string, id: string) {
      const revoked = await repo.revokeApiKey(userId, id, new Date());
      if (revoked.count === 0) throw notFound('API key not found', 'api_key_not_found');
      return { success: true };
    },

    async authenticateKey(token: string | null, acceptedScopes: string[]): Promise<UserContext> {
      if (!token) throw unauthorized('Missing bearer token', 'missing_token');
      const record = await repo.findApiKeyByHash(hashToken(token));
      if (!record || record.revokedAt) throw unauthorized('Invalid API key', 'invalid_api_key');
      if (!acceptedScopes.some((scope) => record.scopes.includes(scope))) {
        throw forbidden('API key scope is not allowed for this operation', 'api_scope_forbidden');
      }
      return userContextFromKey(record);
    },

    async createRun(
      userId: string,
      input: { kind: string; payload?: Record<string, unknown>; scheduleAt?: string; requiresApproval?: boolean },
    ) {
      if (input.payload && hasForbiddenPayload(input.payload)) {
        throw badRequest('GIS run payload must be metadata-only', 'gis_payload_forbidden');
      }
      const run = await repo.createRun({
        userId,
        kind: input.kind,
        status: input.requiresApproval ? 'approval_required' : 'queued',
        payload: toJsonValue({
          ...(input.payload ?? {}),
          scheduleAt: input.scheduleAt,
          requiresApproval: input.requiresApproval === true,
        }),
      });
      if (!input.requiresApproval) {
        await enqueueRun(run.id, input.scheduleAt);
      }
      return toRun(run);
    },

    async getRun(userId: string, id: string) {
      const run = await repo.findRun(userId, id);
      if (!run) throw notFound('Run not found', 'run_not_found');
      return toRun(run);
    },

    async approveRun(userId: string, id: string) {
      const run = await repo.findRun(userId, id);
      if (!run) throw notFound('Run not found', 'run_not_found');
      if (run.status !== 'approval_required') return toRun(run);
      const updated = await repo.updateRun(id, { status: 'queued' });
      await enqueueRun(id);
      return toRun(updated);
    },

    async processGisRun(task: GisRunTask): Promise<void> {
      const run = await repo.findRunById(task.runId);
      if (!run || run.status === 'completed') return;
      await repo.updateRun(task.runId, { status: 'running' });
      await repo.updateRun(task.runId, {
        status: 'completed',
        result: toJsonValue({
          ok: true,
          worker: 'local-gis-worker',
          webhookQueued: Boolean((run.payload as { webhookUrl?: unknown } | null)?.webhookUrl),
        }),
      });
    },
  };
}

export type PublicApiService = ReturnType<typeof createPublicApiService>;
