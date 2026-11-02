import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenContent } from '../../core/privacy.js';
import { isMutatingTool, normalizeAllowedTools } from '../../core/tools.js';
import type { AgentRunStatus } from '../../generated/prisma/index.js';
import type { UserContext } from '../auth/auth.types.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { AgentsRepository } from './agents.repository.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { resolveManagedModelRoute } from '../gateway/gateway.model-routing.js';
import { agentToolRoundsForModel, currentModelId } from '../pricing/curated-models.js';

const MODES = ['reviewer', 'planner', 'editor'];
const RUNTIME_MODES = ['ask', 'plan', 'ask_before_edits', 'auto_edit'];
const TOOL_CATALOG_VERSION = 12;
const DEFAULT_SESSION_TTL_MS = 15 * 60_000;
const DEFAULT_SESSION_MAX_AGE_MS = 4 * 60 * 60_000;
const TERMINAL: ReadonlySet<AgentRunStatus> = new Set(['completed', 'revoked', 'expired']);
const TRANSITIONS: Record<AgentRunStatus, readonly AgentRunStatus[]> = {
  blocked: ['revoked', 'expired'],
  approval_required: ['approved', 'revoked', 'expired'],
  approved: ['completed', 'revoked', 'expired'],
  completed: [],
  revoked: [],
  expired: [],
};

function normalizeMode(mode?: string): string {
  if (mode === 'reviewer') return 'ask';
  if (mode === 'planner') return 'plan';
  if (mode === 'editor') return 'auto_edit';
  return mode ?? 'ask';
}

/** Runtime agent mode → AgentPreset.mode. ask_before_edits uses editor (mutating, approval-gated). */
function presetModeForRuntime(mode: string): string {
  if (mode === 'ask') return 'reviewer';
  if (mode === 'plan') return 'planner';
  return 'editor';
}

function runStatus(mode: string, tools: string[]): AgentRunStatus {
  const mutating = tools.some(isMutatingTool);
  if (mode === 'plan' && tools.length > 0) return 'blocked';
  if (mode === 'ask' && mutating) return 'blocked';
  if (mode === 'ask_before_edits' && mutating) return 'approval_required';
  return 'approved';
}

function assertTransition(from: AgentRunStatus, to: AgentRunStatus): void {
  if (from === to) return;
  if (!TRANSITIONS[from].includes(to)) {
    throw conflict(`Cannot transition agent run from ${from} to ${to}`, 'agent_run_invalid_transition');
  }
}

function isStale(run: { expiresAt: Date | null; maxExpiresAt: Date | null; status: AgentRunStatus }, now: Date): boolean {
  if (TERMINAL.has(run.status)) return false;
  if (run.maxExpiresAt && run.maxExpiresAt <= now) return true;
  if (run.expiresAt && run.expiresAt <= now) return true;
  return false;
}

function toRun(row: {
  id: string;
  workspaceId: string | null;
  mode: string;
  status: AgentRunStatus;
  model: string | null;
  requestedTools: string[];
  approvedAt: Date | null;
  clientSessionId: string | null;
  expiresAt: Date | null;
  completedAt: Date | null;
  revokedAt: Date | null;
}) {
  return {
    id: row.id,
    workspaceId: row.workspaceId ?? undefined,
    mode: row.mode,
    status: row.status,
    model: row.model ?? undefined,
    requestedTools: row.requestedTools,
    approvedAt: row.approvedAt?.toISOString(),
    clientSessionId: row.clientSessionId ?? undefined,
    expiresAt: row.expiresAt?.toISOString(),
    completedAt: row.completedAt?.toISOString(),
    revokedAt: row.revokedAt?.toISOString(),
  };
}

export function createAgentsService(deps: {
  repo: AgentsRepository;
  featureFlagsService: FeatureFlagsService;
  authorize: WorkspaceAuthorizer;
  sessionTtlMs?: number;
  sessionMaxAgeMs?: number;
  now?: () => Date;
  listMcpTools?: (user: UserContext) => Promise<Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    mutating: boolean;
    serverId: string;
    enabled: boolean;
  }>>;
}) {
  const { repo, featureFlagsService, authorize } = deps;
  const sessionTtlMs = deps.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const sessionMaxAgeMs = deps.sessionMaxAgeMs ?? DEFAULT_SESSION_MAX_AGE_MS;
  const clock = deps.now ?? (() => new Date());

  function scopedPreset(
    preset: { mode: string; label: string; allowedTools: string[]; allowedModels: string[] },
    features: { allowedTools: string[]; allowedModels: string[] },
  ) {
    return {
      mode: preset.mode,
      label: preset.label,
      allowedTools: preset.mode === 'planner' ? [] : normalizeAllowedTools(preset.allowedTools).filter((tool) => features.allowedTools.includes(tool)),
      // Model entitlement belongs to the account tier, never to the agent persona.
      allowedModels: features.allowedModels,
    };
  }

  async function policy(user: UserContext) {
    const [features, presets] = await Promise.all([
      featureFlagsService.getFeatures(user.tier),
      repo.listPresets(),
    ]);
    return {
      tier: user.tier,
      toolCatalogVersion: TOOL_CATALOG_VERSION,
      modes: [...MODES, ...RUNTIME_MODES],
      allowedTools: features.allowedTools,
      allowedModels: features.allowedModels,
      presets: presets.map((preset) => scopedPreset(preset, features)),
      mcpTools: ((await deps.listMcpTools?.(user)) ?? []).filter((tool) => tool.enabled),
    };
  }

  async function audit(user: UserContext, input: Record<string, unknown>) {
    if (hasForbiddenContent(input)) throw badRequest('Audit events must be metadata-only', 'audit_content_forbidden');
    const event = await repo.createAuditEvent({
      userId: user.id,
      workspaceId: input.workspaceId ? String(input.workspaceId) : undefined,
      type: String(input.type),
      toolName: input.toolName ? String(input.toolName) : undefined,
      outcome: input.outcome ? String(input.outcome) : undefined,
      metadata: toJsonValue(input.metadata ?? {}),
    });
    return { id: event.id };
  }

  async function expireRun(run: { id: string; status: AgentRunStatus }) {
    assertTransition(run.status, 'expired');
    return repo.updateRun(run.id, { status: 'expired', revokedAt: clock() });
  }

  return {
    async list(user: UserContext) {
      const [features, presets] = await Promise.all([
        featureFlagsService.getFeatures(user.tier),
        repo.listPresets(),
      ]);
      const items = presets.length
        ? presets.map((preset) => scopedPreset(preset, features))
        : MODES.map((mode) => ({
            mode,
            label: mode[0]!.toUpperCase() + mode.slice(1),
            allowedTools: features.allowedTools,
            allowedModels: features.allowedModels,
          }));
      return { toolCatalogVersion: TOOL_CATALOG_VERSION, items };
    },

    policy,

    audit,

    async createRun(user: UserContext, input: { mode: string; workspaceId?: string; model?: string; tools?: string[]; clientSessionId?: string }) {
      const mode = normalizeMode(input.mode);
      if (!RUNTIME_MODES.includes(mode)) throw badRequest(`Unsupported agent mode: ${input.mode}`, 'agent_mode_invalid');
      const features = await featureFlagsService.getFeatures(user.tier);
      const presetMode = presetModeForRuntime(mode);
      const presets = await repo.listPresets();
      const preset = presets.find((item) => item.mode === presetMode);
      if (!preset) throw badRequest(`No agent preset for mode ${presetMode}`, 'agent_preset_not_found');
      // Client-supplied tools are ignored: the preset ∩ tier catalog is authoritative (desktop 1.4.2 compat).
      const requestedTools = scopedPreset(preset, features).allowedTools;
      if (input.model && (!features.allowedModels.includes(currentModelId(input.model)) || input.model === 'openrouter/auto')) {
        throw forbidden(`Model ${input.model} is not available for tier ${user.tier}`, 'model_not_allowed');
      }
      const status = runStatus(mode, requestedTools);
      const mutating = requestedTools.some(isMutatingTool);
      if (mode === 'ask_before_edits' && mutating && (!input.model || !input.clientSessionId)) {
        throw badRequest('Ask-before-edits runs require model and clientSessionId', 'agent_run_binding_required');
      }
      if (input.workspaceId) await authorize(user, input.workspaceId, mutating ? 'write' : 'read');
      const now = clock();
      const maxExpiresAt = new Date(now.getTime() + sessionMaxAgeMs);
      const expiresAt = mode === 'ask_before_edits' && mutating ? new Date(now.getTime() + sessionTtlMs) : undefined;
      const primaryModel = input.model ? resolveManagedModelRoute(input.model).primaryModel : undefined;
      const maxToolRounds = agentToolRoundsForModel(primaryModel);
      const row = await repo.createRun({
        userId: user.id,
        workspaceId: input.workspaceId,
        mode,
        status,
        model: primaryModel,
        requestedTools,
        clientSessionId: input.clientSessionId,
        expiresAt,
        maxExpiresAt,
        maxToolRounds,
        metadata: toJsonValue({ tier: user.tier, presetMode }),
      });
      await audit(user, { type: 'agent_run_created', outcome: status, metadata: { mode, presetMode, toolCount: requestedTools.length } })
        .catch(() => undefined);
      return toRun(row);
    },

    async approveRun(user: UserContext, id: string, clientSessionId: string) {
      const run = await repo.findRun(user.id, id);
      if (!run) throw notFound('Agent run not found', 'agent_run_not_found');
      if (run.clientSessionId !== clientSessionId) throw forbidden('Agent run session does not match', 'agent_run_session_mismatch');
      const now = clock();
      if (isStale(run, now)) {
        await expireRun(run);
        throw forbidden('Agent run has expired', 'agent_run_expired');
      }
      if (run.status === 'approved') return toRun(run);
      assertTransition(run.status, 'approved');
      const approved = await repo.updateRun(id, {
        status: 'approved',
        approvedAt: now,
        expiresAt: new Date(now.getTime() + sessionTtlMs),
      });
      await audit(user, { type: 'agent_run_approved', outcome: 'approved', metadata: { mode: run.mode } })
        .catch(() => undefined);
      return toRun(approved);
    },

    async completeRun(user: UserContext, id: string, clientSessionId: string) {
      const run = await repo.findRun(user.id, id);
      if (!run) throw notFound('Agent run not found', 'agent_run_not_found');
      if (run.clientSessionId !== clientSessionId) throw forbidden('Agent run session does not match', 'agent_run_session_mismatch');
      const now = clock();
      if (isStale(run, now)) {
        await expireRun(run);
        throw forbidden('Agent run has expired', 'agent_run_expired');
      }
      if (run.status === 'completed') return toRun(run);
      assertTransition(run.status, 'completed');
      return toRun(await repo.updateRun(id, { status: 'completed', completedAt: now }));
    },

    async heartbeatSession(user: UserContext, clientSessionId: string) {
      const now = clock();
      const runs = await repo.listSessionRuns(user.id, clientSessionId);
      const stale = runs.filter((run) => isStale(run, now));
      if (stale.length > 0) {
        await Promise.all(stale.map((run) => expireRun(run)));
        throw forbidden('Agent run has expired', 'agent_run_expired');
      }
      const expiresAt = new Date(now.getTime() + sessionTtlMs);
      await repo.extendSessionRuns(user.id, clientSessionId, now, expiresAt);
      return { expiresAt: expiresAt.toISOString() };
    },

    async closeSession(user: UserContext, clientSessionId: string) {
      await repo.revokeSessionRuns(user.id, clientSessionId, clock());
    },

    async authorizeGatewayRequest(user: UserContext, input: {
      mode?: string;
      runId?: string;
      model: string;
      tools: string[];
      clientSessionId?: string;
      workspaceId?: string;
      countToolRound?: boolean;
    }) {
      const mode = normalizeMode(input.mode);
      const mutating = input.tools.filter(isMutatingTool);
      if (input.workspaceId) await authorize(user, input.workspaceId, mutating.length > 0 ? 'write' : 'read');
      let run = input.runId ? await repo.findRun(user.id, input.runId) : null;
      if (input.runId && !run) throw notFound('Agent run not found', 'agent_run_not_found');
      if (run && isStale(run, clock())) {
        run = await expireRun(run);
        throw forbidden('Agent run has expired', 'agent_run_expired');
      }
      if (mode === 'ask_before_edits' && mutating.length > 0 && (!run || run.mode !== 'ask_before_edits')) {
        throw forbidden('Update Strata Desktop to approve this agent task', 'agent_client_upgrade_required');
      }
      const effectiveMode = run?.mode ?? mode;
      if (run?.status === 'blocked') {
        await audit(user, { type: 'policy_denied', outcome: 'blocked', metadata: { mode: effectiveMode, reason: 'run_blocked' } });
        throw forbidden('Agent run is blocked by policy', 'agent_run_blocked');
      }
      if (run?.status === 'expired' || run?.status === 'revoked') {
        throw forbidden('Agent run is no longer active', 'agent_run_inactive');
      }
      if (effectiveMode === 'plan' && input.tools.length > 0) {
        await audit(user, { type: 'policy_denied', outcome: 'denied', metadata: { mode: effectiveMode, reason: 'plan_no_tools' } });
        throw forbidden('Plan mode cannot execute tools', 'agent_mode_forbids_tools');
      }
      if (effectiveMode === 'ask' && mutating.length > 0) {
        await audit(user, { type: 'policy_denied', toolName: mutating[0], outcome: 'denied', metadata: { mode: effectiveMode } });
        throw forbidden('Ask mode cannot execute mutating tools', 'agent_mode_forbids_edits');
      }
      if (effectiveMode === 'ask_before_edits' && mutating.length > 0 && run?.status !== 'approved') {
        await audit(user, { type: 'approval_required', toolName: mutating[0], outcome: 'pending', metadata: { mode: effectiveMode } });
        throw forbidden('Approval is required before executing mutating tools', 'agent_approval_required');
      }
      if (effectiveMode === 'ask_before_edits' && mutating.length > 0) {
        if (!run) throw forbidden('An approved agent run is required', 'agent_run_required');
        if (!input.clientSessionId || run.clientSessionId !== input.clientSessionId) {
          throw forbidden('Agent run session does not match', 'agent_run_session_mismatch');
        }
        if (!run.expiresAt || run.expiresAt <= clock()) throw forbidden('Agent run has expired', 'agent_run_expired');
        if (run.revokedAt || run.completedAt) throw forbidden('Agent run is no longer active', 'agent_run_inactive');
        if ((run.model && currentModelId(run.model)) !== input.model) throw forbidden('Agent run model does not match', 'agent_run_model_mismatch');
        if ((run.workspaceId ?? undefined) !== input.workspaceId) throw forbidden('Agent run workspace does not match', 'agent_run_workspace_mismatch');
        const outsideRun = input.tools.find((tool) => !tool.startsWith('mcp__') && !run.requestedTools.includes(tool));
        if (outsideRun) throw forbidden(`Tool ${outsideRun} was not approved for this task`, 'agent_run_tool_mismatch');
      }
      if (input.countToolRound && run && input.tools.length > 0) {
        const maxToolRounds = run.maxToolRounds ?? 6;
        const incremented = await repo.incrementRound(run.id, maxToolRounds);
        if (incremented.count === 0) {
          await audit(user, { type: 'policy_denied', outcome: 'denied', metadata: { mode: effectiveMode, reason: 'tool_rounds_exhausted' } });
          throw forbidden('Agent tool round limit reached', 'agent_tool_rounds_exhausted');
        }
      }
      return { mode: effectiveMode, runId: run?.id };
    },
  };
}

export type AgentsService = ReturnType<typeof createAgentsService>;
