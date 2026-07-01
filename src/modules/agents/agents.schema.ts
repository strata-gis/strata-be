import { Type } from 'typebox';

const AgentPreset = Type.Object({
    mode: Type.String(),
    label: Type.String(),
    allowedTools: Type.Array(Type.String()),
    allowedModels: Type.Array(Type.String()),
});

export const AgentsResponse = Type.Object({
  items: Type.Array(AgentPreset),
});

export const AgentPolicyResponse = Type.Object({
  tier: Type.String(),
  modes: Type.Array(Type.String()),
  allowedTools: Type.Array(Type.String()),
  allowedModels: Type.Array(Type.String()),
  presets: Type.Array(AgentPreset),
});

export const AuditBody = Type.Object({
  type: Type.String(),
  workspaceId: Type.Optional(Type.String()),
  toolName: Type.Optional(Type.String()),
  outcome: Type.Optional(Type.String()),
  metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const AuditResponse = Type.Object({ id: Type.String() });
