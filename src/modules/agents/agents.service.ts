import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { UserContext } from '../auth/auth.types.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { AgentsRepository } from './agents.repository.js';

const MODES = ['reviewer', 'planner', 'editor'];
const RUNTIME_MODES = ['ask', 'plan', 'ask_before_edits', 'auto_edit'];
const TOOL_CATALOG_VERSION = 2;
const FORBIDDEN_KEYS = new Set(['prompt', 'response', 'messages', 'content']);
const READ_ONLY_TOOL_IDS = [
  'web_search',
  'web_fetch',
  'catalog_search',
  'search_workspace',
  'read_file',
  'list_files',
  'search_files',
  'list_project_layers',
  'get_active_canvas_extent',
  'capture_map_canvas',
  'read_message_log',
  'describe_layer',
  'query_features',
  'identify_features_at',
  'index_status',
];
const MUTATING_TOOL_IDS = [
  'set_canvas_extent',
  'add_layer_from_file',
  'add_layer_from_service',
  'run_processing_algorithm',
  'edit_feature_geometry',
  'update_feature_attributes',
  'calculate_field',
  'batch_update_attributes',
  'select_features',
  'manage_project',
  'configure_snapping',
  'style_layer',
  'style_layer_advanced',
  'create_print_layout',
  'edit_print_layout',
  'export_map',
  'propose_edit',
  'propose_create_file',
  'propose_delete_file',
  'propose_multi_edit',
  'run_python',
  'install_python_package',
  'download_file',
  'reindex_workspace',
  'reindex_layers',
];
const READ_ONLY_TOOLS = new Set(READ_ONLY_TOOL_IDS);

function normalizeAllowedTools(tools: string[]): string[] {
  const normalized: string[] = [];
  const add = (tool: string) => {
    if (!normalized.includes(tool)) normalized.push(tool);
  };
  const addMany = (items: string[]) => items.forEach(add);

  for (const tool of tools) {
    if (tool === 'search') {
      addMany(['search_workspace', 'web_search', 'web_fetch', 'catalog_search']);
    } else if (tool === 'code') {
      addMany(MUTATING_TOOL_IDS);
    } else if (tool === 'vision') {
      add('capture_map_canvas');
    } else {
      add(tool);
    }
  }
  // Search results are only actionable if the agent can also read the pages.
  if (normalized.includes('web_search')) {
    add('web_fetch');
    add('catalog_search');
  }
  return normalized;
}

function hasForbiddenContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenContent);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_KEYS.has(key) || hasForbiddenContent(child));
}

function normalizeMode(mode?: string): string {
  if (mode === 'reviewer') return 'ask';
  if (mode === 'planner') return 'plan';
  if (mode === 'editor') return 'auto_edit';
  return mode ?? 'auto_edit';
}

function isMutatingTool(tool: string): boolean {
  return !READ_ONLY_TOOLS.has(tool);
}

function runStatus(mode: string, tools: string[]): string {
  const mutating = tools.some(isMutatingTool);
  if (mode === 'plan' && tools.length > 0) return 'blocked';
  if (mode === 'ask' && mutating) return 'blocked';
  if (mode === 'ask_before_edits' && mutating) return 'approval_required';
  return 'approved';
}

function toRun(row: {
  id: string;
  workspaceId: string | null;
  mode: string;
  status: string;
  model: string | null;
  requestedTools: string[];
  approvedAt: Date | null;
}) {
  return {
    id: row.id,
    workspaceId: row.workspaceId ?? undefined,
    mode: row.mode,
    status: row.status,
    model: row.model ?? undefined,
    requestedTools: row.requestedTools,
    approvedAt: row.approvedAt?.toISOString(),
  };
}

export function createAgentsService(deps: { repo: AgentsRepository; featureFlagsService: FeatureFlagsService }) {
  const { repo, featureFlagsService } = deps;

  function scopedPreset(
    preset: { mode: string; label: string; allowedTools: string[]; allowedModels: string[] },
    features: { allowedTools: string[]; allowedModels: string[] },
  ) {
    return {
      mode: preset.mode,
      label: preset.label,
      allowedTools: preset.mode === 'planner' ? [] : normalizeAllowedTools(preset.allowedTools).filter((tool) => features.allowedTools.includes(tool)),
      allowedModels: preset.allowedModels.filter((model) => features.allowedModels.includes(model)),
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

    async createRun(user: UserContext, input: { mode: string; workspaceId?: string; model?: string; tools?: string[] }) {
      const mode = normalizeMode(input.mode);
      if (!RUNTIME_MODES.includes(mode)) throw badRequest(`Unsupported agent mode: ${input.mode}`, 'agent_mode_invalid');
      const features = await featureFlagsService.getFeatures(user.tier);
      const requestedTools = [...new Set(input.tools ?? [])];
      const deniedTool = requestedTools.find((tool) => !features.allowedTools.includes(tool));
      if (deniedTool) throw forbidden(`Tool ${deniedTool} is not available for tier ${user.tier}`, 'tool_not_allowed');
      if (input.model && !features.allowedModels.includes(input.model)) {
        throw forbidden(`Model ${input.model} is not available for tier ${user.tier}`, 'model_not_allowed');
      }
      const status = runStatus(mode, requestedTools);
      const row = await repo.createRun({
        userId: user.id,
        workspaceId: input.workspaceId,
        mode,
        status,
        model: input.model,
        requestedTools,
        metadata: toJsonValue({ tier: user.tier }),
      });
      await audit(user, { type: 'agent_run_created', outcome: status, metadata: { mode, toolCount: requestedTools.length } })
        .catch(() => undefined);
      return toRun(row);
    },

    async approveRun(user: UserContext, id: string) {
      const run = await repo.findRun(user.id, id);
      if (!run) throw notFound('Agent run not found', 'agent_run_not_found');
      if (run.status !== 'approval_required') return toRun(run);
      const approved = await repo.updateRunStatus(id, 'approved', new Date());
      await audit(user, { type: 'agent_run_approved', outcome: 'approved', metadata: { mode: run.mode } })
        .catch(() => undefined);
      return toRun(approved);
    },

    async authorizeGatewayRequest(user: UserContext, input: { mode?: string; runId?: string; model: string; tools: string[] }) {
      const mode = normalizeMode(input.mode);
      const mutating = input.tools.filter(isMutatingTool);
      const run = input.runId ? await repo.findRun(user.id, input.runId) : null;
      if (input.runId && !run) throw notFound('Agent run not found', 'agent_run_not_found');
      const effectiveMode = run?.mode ?? mode;
      if (run?.status === 'blocked') {
        await audit(user, { type: 'policy_denied', outcome: 'blocked', metadata: { mode: effectiveMode, reason: 'run_blocked' } });
        throw forbidden('Agent run is blocked by policy', 'agent_run_blocked');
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
      return { mode: effectiveMode, runId: run?.id };
    },
  };
}

export type AgentsService = ReturnType<typeof createAgentsService>;
