import { badRequest } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { UserContext } from '../auth/auth.types.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { AgentsRepository } from './agents.repository.js';

const MODES = ['reviewer', 'planner', 'editor'];
const FORBIDDEN_KEYS = new Set(['prompt', 'response', 'messages', 'content']);

function hasForbiddenContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenContent);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_KEYS.has(key) || hasForbiddenContent(child));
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
      allowedTools: preset.allowedTools.filter((tool) => features.allowedTools.includes(tool)),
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
      modes: MODES,
      allowedTools: features.allowedTools,
      allowedModels: features.allowedModels,
      presets: presets.map((preset) => scopedPreset(preset, features)),
    };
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
      return { items };
    },

    policy,

    async audit(user: UserContext, input: Record<string, unknown>) {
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
    },
  };
}

export type AgentsService = ReturnType<typeof createAgentsService>;
