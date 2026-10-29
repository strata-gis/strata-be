import type { AppConfig } from '../../core/config.js';
import type { Database } from '../../core/prisma.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { AuthService } from '../auth/auth.service.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { ArtifactResolver } from '../datahub/artifact-resolvers.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import type { GatewayService } from '../gateway/gateway.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { createGatewayChatModel } from './ai/gateway-chat-model.js';
import { createAgentJobsDispatcher } from './agent-jobs.dispatch.js';
import { createAgentJobsLeaseRepository } from './agent-jobs.lease.repository.js';
import { createAgentJobsMcpExecutor } from './agent-jobs.mcp.js';
import { createAgentJobsQueries } from './agent-jobs.queries.js';
import { createAgentJobsReconciler } from './agent-jobs.reconciler.js';
import { createAgentJobsRecoveryRepository } from './agent-jobs.recovery.repository.js';
import { createAgentRegistry } from './agent-jobs.registry.js';
import { createAgentJobsRepository } from './agent-jobs.repository.js';
import { createAgentJobsRoutes } from './agent-jobs.routes.js';
import { createAgentJobsService } from './agent-jobs.service.js';
import { createAgentJobsTaskRoutes } from './agent-jobs.task-routes.js';
import type { AgentDefinition } from './agent-jobs.types.js';
import { createAgentJobsWorker } from './agent-jobs.worker.js';
import { createJobFiles } from './agent-jobs.files.js';

/** Wires the agent-jobs module so app.ts only registers routes and the artifact resolver. */
export function createAgentJobsModule(deps: {
  config: AppConfig;
  prisma: Database;
  taskQueue: TaskQueue;
  storage: ArtifactStorage;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  creditsService: Pick<CreditsService, 'resolveAccountId' | 'getBalance'>;
  gatewayService: Pick<GatewayService, 'prepare'>;
  authService: Pick<AuthService, 'getUserContext'>;
  definitions: readonly AgentDefinition[];
  authorizeWorkspace: WorkspaceAuthorizer;
}) {
  const { config, storage } = deps;
  const repo = createAgentJobsRepository(deps.prisma);
  const lease = createAgentJobsLeaseRepository(deps.prisma);
  const recovery = createAgentJobsRecoveryRepository(deps.prisma);
  const registry = createAgentRegistry(deps.definitions, config.AGENT_JOBS_AGENTS);
  const dispatchPending = createAgentJobsDispatcher({ recovery, taskQueue: deps.taskQueue });
  const service = createAgentJobsService({ enabled: config.AGENT_JOBS_ENABLED, remoteRunnerEnabled: config.REMOTE_RUNNER_ENABLED,
    gisWorkerEnabled: config.GIS_WORKER_ENABLED, maxActivePerUser: config.AGENT_JOBS_MAX_ACTIVE_PER_USER,
    repo, lease, registry, pricingRepo: deps.pricingRepo, creditsService: deps.creditsService, dispatchPending,
    authorizeWorkspace: deps.authorizeWorkspace });
  const queries = createAgentJobsQueries({ repo, service, registry, pricingRepo: deps.pricingRepo, storage });
  const processRun = createAgentJobsWorker({
    repo, lease, registry, storage, dispatchPending,
    getUserContext: (userId) => deps.authService.getUserContext(userId),
    createModel: (user, jobId) => createGatewayChatModel({ gateway: deps.gatewayService, user, jobId, timeoutMs: config.AGENT_JOBS_LLM_TIMEOUT_MS }),
    approvalTtlMs: config.AGENT_JOBS_APPROVAL_TTL_SECONDS * 1000,
    artifactTtlMs: config.AGENT_JOBS_ARTIFACT_TTL_SECONDS * 1000,
  });
  const reconcile = createAgentJobsReconciler({ recovery, lease, storage, dispatchPending });
  const artifactResolver: ArtifactResolver = async (path) => {
    if (!path.startsWith('agent-jobs/')) return null;
    const artifact = await repo.findArtifactByPath(path);
    if (!artifact || !artifact.downloadable || artifact.deletedAt) return null;
    return { expiresAt: artifact.expiresAt, contentType: artifact.contentType, fileName: artifact.name.split('/').at(-1) };
  };
  const mcpExecutor = createAgentJobsMcpExecutor({ registry, service, queries,
    maxCreditsFor: async (agentId) => {
      const definition = registry.get(agentId);
      if (!definition) return 0;
      const flat = (await deps.pricingRepo.findToolPrice(definition.pricing.flatToolPrice))?.credits ?? definition.pricing.flatFallbackCredits;
      return flat + definition.pricing.llmMaxCredits;
    } });
  return {
    routes: createAgentJobsRoutes({ service, queries }),
    /** Exposed through the builtin MCP server `strata-agents` only while AGENT_JOBS_ENABLED is on. */
    mcpExecutor,
    taskRoutes: createAgentJobsTaskRoutes({ config, processRun, reconcile }),
    artifactResolver,
    registry,
    service,
    lease,
    createFiles: (jobId: string) => createJobFiles({ storage, repo, jobId,
      ttlMs: config.AGENT_JOBS_ARTIFACT_TTL_SECONDS * 1000 }),
    queries,
    processRun,
    reconcile,
    dispatchPending,
  };
}

export type AgentJobsModule = ReturnType<typeof createAgentJobsModule>;
