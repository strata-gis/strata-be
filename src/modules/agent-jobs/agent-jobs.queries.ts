import { conflict } from '../../core/errors.js';
import type { AgentJobStatus } from '../../generated/prisma/index.js';
import type { UserContext } from '../auth/auth.types.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { AgentRegistry } from './agent-jobs.registry.js';
import type { AgentJobsRepository } from './agent-jobs.repository.js';
import type { AgentJobListQuery } from './agent-jobs.schema.js';
import type { AgentJobsService } from './agent-jobs.service.js';
import { ACTIVE_STATUSES, TERMINAL_STATUSES, isTerminal } from './agent-jobs.types.js';
import type { AgentJobResultView } from './agent-jobs.view-schema.js';
import { artifactViews, eventView, jobView, statusView } from './agent-jobs.views.js';

const POLL_MS = 400;

/** Contents of the `result.json` artifact every agent writes on completion. */
export interface AgentResultDocument {
  summary: string;
  summarySource: string;
  metrics: Record<string, unknown>;
  citations: Array<{ id: string; label: string }>;
  provenance: AgentJobResultView['provenance'];
  decisionCase: Record<string, unknown>;
  disclaimer: string;
}

export function createAgentJobsQueries(deps: {
  repo: AgentJobsRepository;
  service: Pick<AgentJobsService, 'ownedJob' | 'view' | 'authorizeWorkspace'>;
  registry: AgentRegistry;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  storage: ArtifactStorage;
  sleep?: (ms: number) => Promise<void>;
}) {
  const { repo, service } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    async definitions(user: UserContext) {
      const items = await Promise.all(deps.registry.list(user.tier).map(async (definition) => {
        const flat = (await deps.pricingRepo.findToolPrice(definition.pricing.flatToolPrice))?.credits ?? definition.pricing.flatFallbackCredits;
        return {
          id: definition.id, version: definition.version, title: definition.title, description: definition.description,
          inputSchema: definition.inputSchema as unknown as Record<string, unknown>,
          maxCredits: flat + definition.pricing.llmMaxCredits,
          gates: definition.gates.map((gate) => ({ ...gate })), phases: definition.phases.map((phase) => ({ ...phase })),
          deadlineSeconds: Math.round(definition.deadlineMs / 1000),
        };
      }));
      return { items };
    },

    async get(user: UserContext, id: string) {
      await service.ownedJob(user, id);
      return service.view(id);
    },

    async list(user: UserContext, query: AgentJobListQuery) {
      await service.authorizeWorkspace(user, query.workspaceId, 'read');
      const statuses: AgentJobStatus[] | undefined = query.status === 'active' ? [...ACTIVE_STATUSES]
        : query.status === 'terminal' ? [...TERMINAL_STATUSES] : undefined;
      const limit = query.limit ?? 20;
      const rows = await repo.listJobs(query.workspaceId, { statuses, chatSessionId: query.chatSessionId, clientSessionId: query.clientSessionId,
        limit, cursor: query.cursor });
      const page = rows.slice(0, limit);
      return { items: page.map((job) => jobView(job)), nextCursor: rows.length > limit ? page.at(-1)!.id : null };
    },

    /** Long-poll: returns as soon as new events exist, the job ends, or `waitSeconds` elapse (≤ 12 s). */
    async events(user: UserContext, id: string, afterSeq: number, waitSeconds: number, limit: number) {
      await service.ownedJob(user, id);
      const until = Date.now() + Math.min(12, Math.max(0, waitSeconds)) * 1000;
      for (;;) {
        const [job, events] = await Promise.all([repo.findJob(id), repo.listEvents(id, afterSeq, limit + 1)]);
        const done = !job || isTerminal(job.status);
        if (events.length > 0 || done || Date.now() >= until) {
          const page = events.slice(0, limit);
          return {
            jobId: id,
            status: statusView(job?.status ?? 'CANCELLED'),
            terminal: done,
            events: page.map(eventView),
            nextAfterSeq: page.at(-1)?.seq ?? afterSeq,
            hasMore: events.length > limit,
          };
        }
        await sleep(POLL_MS);
      }
    },

    async result(user: UserContext, id: string): Promise<AgentJobResultView> {
      const job = await service.ownedJob(user, id);
      if (!isTerminal(job.status)) throw conflict('Agent job has not finished yet', 'agent_job_not_finished');
      const artifacts = await repo.listArtifacts(id);
      const resultFile = artifacts.find((artifact) => artifact.name === 'result.json');
      const document = resultFile
        ? JSON.parse((await deps.storage.read(resultFile.storagePath)).toString('utf8')) as AgentResultDocument
        : null;
      return {
        jobId: job.id,
        agentId: job.agentId,
        status: statusView(job.status),
        summary: document?.summary ?? '',
        summarySource: document?.summarySource ?? 'none',
        metrics: document?.metrics ?? {},
        citations: document?.citations ?? [],
        artifacts: await artifactViews(artifacts, deps.storage),
        provenance: document?.provenance ?? { sourceId: `agent:${job.agentId}`, endpointId: `agent:${job.agentId}:v${job.agentVersion}`,
          sourceName: 'Strata agent job', serviceUri: `strata:agent-jobs/${job.id}`, license: 'n/a', attribution: 'Strata', trustLevel: 'derived' },
        decisionCase: document?.decisionCase ?? {},
        disclaimer: document?.disclaimer ?? '',
      };
    },

    async reviews(user: UserContext, id: string) {
      await service.ownedJob(user, id);
      return { items: (await repo.listReviews(id)).map((review) => ({ id: review.id, reviewerId: review.reviewerId,
        reviewerRole: review.reviewerRole, motivation: review.motivation, decision: review.decision,
        diff: review.diff as Record<string, unknown>, createdAt: review.createdAt.toISOString() })) };
    },
  };
}

export type AgentJobsQueries = ReturnType<typeof createAgentJobsQueries>;
