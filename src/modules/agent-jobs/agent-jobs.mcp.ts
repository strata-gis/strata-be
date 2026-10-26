import { randomUUID } from 'node:crypto';
import { badGateway, isAppError } from '../../core/errors.js';
import type { McpCallContext, McpExecutor } from '../mcp/mcp.types.js';
import { compactResult, GENERIC_TOOLS, startTool, startToolName, statusOutput } from './agent-jobs.mcp-tools.js';
import type { AgentJobsQueries } from './agent-jobs.queries.js';
import type { AgentRegistry } from './agent-jobs.registry.js';
import type { AgentJobsService } from './agent-jobs.service.js';

const integer = (value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  Math.min(max, Math.max(0, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback));

/** Business refusals come back as objects (HTTP 200): the desktop treats 409/422/5xx as "outcome uncertain". */
function rejected(error: unknown) {
  if (!isAppError(error) || error.statusCode >= 500) throw error;
  const details = error.details as { requiredMaxCredits?: number } | undefined;
  return { status: 'rejected', terminal: true, reason: error.code, message: error.message,
    ...(details?.requiredMaxCredits ? { required_max_credits: details.requiredMaxCredits } : {}) };
}

/** Builtin MCP server `strata-agents`: the desktop chat reaches agent jobs without a new release. */
export function createAgentJobsMcpExecutor(deps: {
  registry: AgentRegistry;
  service: AgentJobsService;
  queries: AgentJobsQueries;
  maxCreditsFor(agentId: string): Promise<number>;
}): McpExecutor {
  const { service, queries } = deps;

  async function status(ctx: McpCallContext, id: string, afterSeq: number, poll: number, waitSeconds: number) {
    try {
      const events = await queries.events(ctx.user, id, afterSeq, waitSeconds, 20);
      const view = await service.view(id);
      const output = statusOutput(view, events.events, events.nextAfterSeq, poll);
      return view.terminal ? { ...output, result: compactResult(await queries.result(ctx.user, id)) } : output;
    } catch (error) {
      if (isAppError(error) && error.code === 'agent_job_not_found') return { job_id: id, status: 'not_found', terminal: true };
      throw error;
    }
  }

  return {
    async listTools() {
      const starts = await Promise.all(deps.registry.list().map(async (definition) => startTool(definition, await deps.maxCreditsFor(definition.id))));
      return [...starts, ...GENERIC_TOOLS];
    },

    async callTool(name, args, ctx) {
      if (!ctx) throw badGateway('strata-agents needs the caller context', 'mcp_context_missing');
      const id = String(args.job_id ?? '');
      const definition = deps.registry.list().find((item) => startToolName(item) === name);
      if (definition) {
        if (!ctx.workspaceId) return { status: 'rejected', terminal: true, reason: 'workspace_required', message: 'A workspace is required' };
        const { max_credits: maxCredits, ...input } = args;
        const context = { clientSessionId: ctx.agentClientSessionId, agentRunId: ctx.agentRunId, workspaceId: ctx.workspaceId,
          agentMode: ctx.agentMode, chatSessionId: ctx.chatSessionId };
        try {
          const job = await service.create(ctx.user, { agentId: definition.id, input, maxCredits: integer(maxCredits, 0),
            context: { ...context, workspaceId: ctx.workspaceId } },
          `mcp:${ctx.idempotencyKey ?? randomUUID()}`, 'mcp');
          return { ...statusOutput(job, [], job.lastSeq, 0), replayed: job.replayed };
        } catch (error) { return rejected(error); }
      }
      switch (name) {
        case 'agent_job_status':
          return status(ctx, id, integer(args.after_seq, 0), integer(args.poll, 1), integer(args.wait_seconds, 10, 12));
        case 'agent_job_result':
          try {
            return { job_id: id, status: (await service.view(id)).status, terminal: true, ...compactResult(await queries.result(ctx.user, id)) };
          } catch (error) {
            if (isAppError(error) && error.code === 'agent_job_not_finished') return status(ctx, id, 0, 1, 0);
            if (isAppError(error) && error.code === 'agent_job_not_found') return { job_id: id, status: 'not_found', terminal: true };
            throw error;
          }
        case 'agent_job_approve':
          try {
            const diff = args.diff && typeof args.diff === 'object' && !Array.isArray(args.diff) ? args.diff as Record<string, unknown> : {};
            const view = await service.approve(ctx.user, id, { gate: String(args.gate ?? ''), decision: args.decision === 'reject' ? 'reject' : 'approve',
              motivation: String(args.motivation ?? 'User confirmed after reviewing the proposal'), diff },
              'mcp', ctx.agentMode);
            return statusOutput(view, [], view.lastSeq, 0);
          } catch (error) { return rejected(error); }
        case 'agent_job_cancel':
          try {
            const view = await service.cancel(ctx.user, id);
            return statusOutput(view, [], view.lastSeq, 0);
          } catch (error) { return rejected(error); }
        case 'agent_job_list': {
          const list = await queries.list(ctx.user, { workspaceId: String(ctx.workspaceId ?? ''),
            status: args.active_only === false ? 'all' : 'active', limit: integer(args.limit, 5, 10) || 5 });
          return { jobs: list.items.map((job) => ({ job_id: job.id, agent: job.agentId, status: job.status, terminal: job.terminal,
            created_at: job.createdAt, budget: { max_credits: job.budget.maxCredits, spent_credits: job.budget.spentCredits } })) };
        }
        case 'agent_job_quote':
          try {
            const input = args.input && typeof args.input === 'object' ? args.input as Record<string, unknown> : {};
            return await service.quote(ctx.user, { agentId: String(args.agent_id ?? ''), input });
          } catch (error) { return rejected(error); }
        default:
          throw badGateway(`Unknown strata-agents tool: ${name}`, 'mcp_tool_unknown');
      }
    },
  };
}
