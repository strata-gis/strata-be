import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../core/errors.js';
import { requestIdentity } from '../../core/idempotency.js';
import { toJsonValue } from '../../core/json.js';
import type { GisRunTask, TaskQueue } from '../../core/tasks.js';
import { generateOpaqueToken, hashToken } from '../../core/tokens.js';
import type { UserContext } from '../auth/auth.types.js';
import type { AgentJobsLeaseRepository } from '../agent-jobs/agent-jobs.lease.repository.js';
import type { JobFiles } from '../agent-jobs/agent-jobs.files.js';
import type { AgentJobsService } from '../agent-jobs/agent-jobs.service.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import type { PublicApiRepository } from './public-api.repository.js';
import type { GisWorkerExecutor } from './gis-worker.executor.js';

const VALID_SCOPES = new Set(['gis:run', 'gis:read', 'webhook:write']);
const FORBIDDEN_PAYLOAD_KEYS = new Set(['geometry', 'coordinates', 'datasourceUri', 'datasourceURI', 'wkt']);

function toKey(row: { id: string; tokenPrefix: string; name: string | null; scopes: string[] }, token?: string) {
  return { id: row.id, token, tokenPrefix: row.tokenPrefix, name: row.name ?? undefined, scopes: row.scopes };
}

function toRun(row: { id: string; workspaceId: string; kind: string; status: string; result: unknown; agentJob?: { id: string } | null }) {
  return { id: row.id, workspaceId: row.workspaceId, agentJobId: row.agentJob?.id ?? '', kind: row.kind, status: row.status,
    result: row.result ?? undefined };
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

export function createPublicApiService(deps: { enabled: boolean; repo: PublicApiRepository; taskQueue: TaskQueue;
  authorizeWorkspace: WorkspaceAuthorizer; agentJobs: Pick<AgentJobsService, 'create'>;
  agentLease: Pick<AgentJobsLeaseRepository, 'claim' | 'finish' | 'progress' | 'event'>;
  createFiles: (jobId: string) => JobFiles; worker: GisWorkerExecutor }) {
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
      user: UserContext,
      input: { workspaceId: string; kind: string; maxCredits: number; payload?: Record<string, unknown>; scheduleAt?: string; requiresApproval?: boolean },
      idempotencyKey: unknown,
    ) {
      if (!deps.enabled) throw forbidden('GIS worker is not enabled', 'gis_worker_disabled');
      await deps.authorizeWorkspace(user, input.workspaceId, 'write');
      if (!/^agent:[a-z0-9][a-z0-9_-]{0,59}$/.test(input.kind)) {
        throw badRequest('GIS worker kind must be agent:<agentId>', 'gis_kind_invalid');
      }
      const identity = requestIdentity(user.id, idempotencyKey, 'gis_worker_run', input);
      const replay = await repo.findRunByKey(input.workspaceId, identity.key);
      if (replay) {
        if (replay.payloadHash !== identity.payloadHash) throw conflict('Idempotency key already used with another GIS run', 'idempotency_conflict');
        return toRun(replay);
      }
      if (input.payload && hasForbiddenPayload(input.payload)) {
        throw badRequest('GIS run payload must be metadata-only', 'gis_payload_forbidden');
      }
      const agentId = input.kind.slice('agent:'.length);
      const job = await deps.agentJobs.create(user, { agentId, executorKind: 'GIS_WORKER', input: input.payload ?? {}, maxCredits: input.maxCredits,
        context: { workspaceId: input.workspaceId } }, identity.key, 'public_api');
      const existing = await repo.findRunByAgentJob(job.id);
      if (existing) return toRun(existing);
      const run = await repo.createRun({
        userId: user.id,
        workspaceId: input.workspaceId,
        agentJobId: job.id,
        idempotencyKey: identity.key,
        payloadHash: identity.payloadHash,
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

    async getRun(user: UserContext, id: string) {
      if (!deps.enabled) throw forbidden('GIS worker is not enabled', 'gis_worker_disabled');
      const run = await repo.findRunById(id);
      if (!run) throw notFound('Run not found', 'run_not_found');
      await deps.authorizeWorkspace(user, run.workspaceId, 'read');
      return toRun(run);
    },

    async approveRun(user: UserContext, id: string) {
      if (!deps.enabled) throw forbidden('GIS worker is not enabled', 'gis_worker_disabled');
      const run = await repo.findRunById(id);
      if (!run) throw notFound('Run not found', 'run_not_found');
      await deps.authorizeWorkspace(user, run.workspaceId, 'write');
      if (run.status !== 'approval_required') return toRun(run);
      const updated = await repo.updateRun(id, { status: 'queued' });
      await enqueueRun(id);
      return toRun(updated);
    },

    async processGisRun(task: GisRunTask): Promise<void> {
      const run = await repo.findRunById(task.runId);
      if (!run || run.status === 'completed') return;
      if (!run.agentJob) {
        await repo.updateRun(task.runId, { status: 'failed', result: toJsonValue({ ok: false, error: 'Canonical agent job is missing' }) });
        return;
      }
      const jobId = run.agentJob.id;
      const lease = await deps.agentLease.claim(jobId);
      if (!lease) return;
      await repo.updateRun(task.runId, { status: 'running' });
      try {
        await deps.agentLease.progress(jobId, lease, 'gis_worker', 0, 1);
        const output = await deps.worker.run({ runId: run.id, kind: run.kind,
          payload: (run.payload ?? {}) as Record<string, unknown> });
        const files = deps.createFiles(jobId);
        const artifacts = [];
        for (const artifact of output.artifacts) {
          artifacts.push(await files.put(artifact.name, artifact.content, artifact));
        }
        const resultDocument = {
          summary: output.summary, summarySource: 'deterministic', metrics: output.metrics, citations: [],
          provenance: { sourceId: `gis-worker:${run.kind}`, endpointId: output.worker, sourceName: 'STRATA GIS worker',
            serviceUri: `strata:gis-runs/${run.id}`, license: 'n/a', attribution: 'STRATA', trustLevel: 'derived' },
          decisionCase: output.decisionCase, disclaimer: 'Automated GIS output; expert review is required before operational use.',
        };
        const resultFile = await files.put('result.json', JSON.stringify(resultDocument),
          { role: 'output', format: 'JSON', downloadable: true });
        const result = { ok: true, worker: output.worker, artifacts: [...artifacts, resultFile],
          webhookQueued: Boolean((run.payload as { webhookUrl?: unknown } | null)?.webhookUrl) };
        await deps.agentLease.event(jobId, lease, 'artifact', { count: artifacts.length + 1 });
        await deps.agentLease.progress(jobId, lease, 'gis_worker', 1, 1);
        await repo.updateRun(task.runId, { status: 'completed', result: toJsonValue(result) });
        await deps.agentLease.finish(jobId, lease, { status: 'SUCCEEDED', result });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'GIS worker failed';
        await repo.updateRun(task.runId, { status: 'failed', result: toJsonValue({ ok: false, error: message.slice(0, 300) }) });
        await deps.agentLease.finish(jobId, lease, { status: 'FAILED', errorCode: 'gis_worker_failed', error: message });
      }
    },
  };
}

export type PublicApiService = ReturnType<typeof createPublicApiService>;
