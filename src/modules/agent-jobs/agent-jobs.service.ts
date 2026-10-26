import { Value } from 'typebox/value';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { payloadHash, requestIdentity } from '../../core/idempotency.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { WorkspaceAuthorizer, WorkspaceCapability } from '../workspaces/workspaces.authorizer.js';
import type { AgentJobsLeaseRepository } from './agent-jobs.lease.repository.js';
import type { AgentRegistry } from './agent-jobs.registry.js';
import type { AgentJobsRepository } from './agent-jobs.repository.js';
import type { AgentJobApproveBody, AgentJobContextBody, CreateAgentJobBody } from './agent-jobs.schema.js';
import type { AgentDefinition, AgentJobOrigin } from './agent-jobs.types.js';
import type { AgentJobQuoteResponse } from './agent-jobs.view-schema.js';
import { jobView } from './agent-jobs.views.js';

export interface AgentJobsServiceDeps {
  enabled: boolean;
  remoteRunnerEnabled: boolean;
  gisWorkerEnabled: boolean;
  maxActivePerUser: number;
  repo: AgentJobsRepository;
  lease: Pick<AgentJobsLeaseRepository, 'finish'>;
  registry: AgentRegistry;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  creditsService: Pick<CreditsService, 'resolveAccountId' | 'getBalance'>;
  dispatchPending(): Promise<void>;
  authorizeWorkspace: WorkspaceAuthorizer;
}

/** Commands on agent jobs; reads live in agent-jobs.queries.ts. */
export function createAgentJobsService(deps: AgentJobsServiceDeps) {
  const { repo, registry } = deps;

  function assertEnabled() {
    if (!deps.enabled) throw forbidden('Agent jobs are not enabled', 'agent_jobs_disabled');
  }

  function definitionFor(user: UserContext, agentId: string): AgentDefinition {
    const definition = registry.get(agentId);
    if (!definition) throw notFound(`Agent ${agentId} not found`, 'agent_not_found');
    if (!registry.allows(definition, user.tier)) throw forbidden(`Agent ${agentId} is not available for tier ${user.tier}`, 'agent_tier_not_allowed');
    return definition;
  }

  function validInput(definition: AgentDefinition, input: unknown): Record<string, unknown> {
    if (!Value.Check(definition.inputSchema, input)) {
      const errors = [...Value.Errors(definition.inputSchema, input)].slice(0, 5).map((error) => `${error.instancePath || '/'} ${error.message}`);
      throw badRequest(`Invalid input for ${definition.id}: ${errors.join('; ')}`, 'agent_input_invalid');
    }
    return definition.validateInput(input);
  }

  async function prices(definition: AgentDefinition) {
    const flat = (await deps.pricingRepo.findToolPrice(definition.pricing.flatToolPrice))?.credits ?? definition.pricing.flatFallbackCredits;
    return { flat, llm: definition.pricing.llmMaxCredits, max: flat + definition.pricing.llmMaxCredits };
  }

  async function ownedJob(user: UserContext, id: string, capability: WorkspaceCapability = 'read') {
    const job = await repo.findJob(id);
    if (!job) throw notFound('Agent job not found', 'agent_job_not_found');
    await deps.authorizeWorkspace(user, job.workspaceId, capability);
    return job;
  }

  async function view(id: string) {
    const job = await repo.findJob(id);
    if (!job) throw notFound('Agent job not found', 'agent_job_not_found');
    const approval = job.pendingGate ? await repo.findLatestEvent(id, 'approval_required') : null;
    return jobView(job, approval);
  }

  return {
    async quote(user: UserContext, input: { agentId: string; input: Record<string, unknown> }): Promise<AgentJobQuoteResponse> {
      assertEnabled();
      const definition = definitionFor(user, input.agentId);
      validInput(definition, input.input);
      const price = await prices(definition);
      const balance = await deps.creditsService.getBalance(user.id);
      return { agentId: definition.id, maxCredits: price.max, breakdown: { flat: price.flat, llm: price.llm },
        gates: definition.gates.map((gate) => gate.id), affordable: balance.available >= price.max, availableCredits: balance.available };
    },

    /** Idempotent per (user, Idempotency-Key): a replay returns the same job and charges nothing. */
    async create(user: UserContext, body: CreateAgentJobBody, idempotencyKey: unknown, origin: AgentJobOrigin) {
      assertEnabled();
      if (body.executorKind === 'DEVICE' && !deps.remoteRunnerEnabled) throw forbidden('Remote runner is not enabled', 'remote_runner_disabled');
      if (body.executorKind === 'GIS_WORKER' && !deps.gisWorkerEnabled) throw forbidden('GIS worker is not enabled', 'gis_worker_disabled');
      const identity = requestIdentity(user.id, idempotencyKey, 'agent_job', { agentId: body.agentId, input: body.input,
        maxCredits: body.maxCredits, executorKind: body.executorKind ?? 'SERVER', context: body.context });
      const existing = await repo.findByIdempotencyKey(user.id, identity.key);
      if (existing) {
        if (existing.payloadHash !== identity.payloadHash) throw conflict('Idempotency key already used with another payload', 'idempotency_conflict');
        return { ...(await view(existing.id)), replayed: true };
      }
      const definition = definitionFor(user, body.agentId);
      const executorKind = body.executorKind ?? 'SERVER';
      if (definition.executorKinds && !definition.executorKinds.includes(executorKind)) {
        throw badRequest(`${definition.id} does not support ${executorKind}`, 'agent_executor_unsupported');
      }
      const input = validInput(definition, body.input);
      const price = await prices(definition);
      if (body.maxCredits < price.max) {
        throw badRequest(`maxCredits must be at least ${price.max} for ${definition.id}`, 'max_credits_too_low', { requiredMaxCredits: price.max });
      }
      const context: AgentJobContextBody = body.context;
      await deps.authorizeWorkspace(user, context.workspaceId, 'write');
      const now = Date.now();
      try {
        const job = await repo.createJob({
          userId: user.id,
          accountId: await deps.creditsService.resolveAccountId(user.id),
          agentId: definition.id,
          agentVersion: definition.version,
          executorKind: body.executorKind ?? 'SERVER',
          origin,
          input,
          inputHash: payloadHash(definition.id, input),
          idempotencyKey: identity.key,
          payloadHash: identity.payloadHash,
          prices: { flat: price.flat, llm: price.llm },
          budgetCredits: price.max,
          progressTotal: definition.phases.length,
          deadline: new Date(now + definition.deadlineMs),
          expiresAt: new Date(now + 30 * 86_400_000),
          ...context,
        }, deps.maxActivePerUser);
        if ((body.executorKind ?? 'SERVER') === 'SERVER') await deps.dispatchPending();
        return { ...(await view(job.id)), replayed: false };
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
        const raced = await repo.findByIdempotencyKey(user.id, identity.key);
        if (!raced || raced.payloadHash !== identity.payloadHash) throw error;
        return { ...(await view(raced.id)), replayed: true };
      }
    },

    async cancel(user: UserContext, id: string) {
      await ownedJob(user, id, 'write');
      const before = await repo.requestCancel(id);
      // Nobody is running an idle job: stop it now and settle what it spent.
      if (before.status === 'QUEUED' || before.status === 'AWAITING_APPROVAL') {
        await deps.lease.finish(id, null, { status: 'CANCELLED', errorCode: 'agent_job_cancelled' });
      }
      return view(id);
    },

    async approve(user: UserContext, id: string, body: AgentJobApproveBody, via: AgentJobOrigin, agentMode?: string) {
      const job = await ownedJob(user, id, 'write');
      const { role } = await deps.authorizeWorkspace(user, job.workspaceId, 'write');
      if (job.status !== 'AWAITING_APPROVAL' || job.pendingGate !== body.gate) {
        throw conflict(`Agent job is not waiting for approval of ${body.gate}`, 'agent_job_not_awaiting_approval');
      }
      if (body.decision === 'reject') {
        await repo.recordDecision({ jobId: id, reviewerId: user.id, reviewerRole: role,
          motivation: body.motivation, decision: body.decision, diff: body.diff });
        await deps.lease.finish(id, null, { status: 'CANCELLED', errorCode: 'agent_job_rejected' });
        return view(id);
      }
      const definition = registry.get(job.agentId, job.agentVersion);
      const deadline = new Date(Date.now() + (definition?.deadlineMs ?? 20 * 60_000));
      const approved = await repo.approve(id, { gate: body.gate, at: new Date().toISOString(), via,
        motivation: body.motivation, diff: body.diff, ...(agentMode ? { agentMode } : {}) }, deadline,
      { reviewerId: user.id, reviewerRole: role, motivation: body.motivation, decision: body.decision, diff: body.diff });
      if (!approved) throw conflict(`Agent job is not waiting for approval of ${body.gate}`, 'agent_job_not_awaiting_approval');
      await deps.dispatchPending();
      return view(id);
    },

    view,
    ownedJob,
    authorizeWorkspace: deps.authorizeWorkspace,
  };
}

export type AgentJobsService = ReturnType<typeof createAgentJobsService>;
