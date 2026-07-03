import { Type } from 'typebox';

const AgentPreset = Type.Object({
    mode: Type.String(),
    label: Type.String(),
    allowedTools: Type.Array(Type.String()),
    allowedModels: Type.Array(Type.String()),
});

export const AgentsResponse = Type.Object({
  toolCatalogVersion: Type.Integer(),
  items: Type.Array(AgentPreset),
});

export const AgentPolicyResponse = Type.Object({
  tier: Type.String(),
  toolCatalogVersion: Type.Integer(),
  modes: Type.Array(Type.String()),
  allowedTools: Type.Array(Type.String()),
  allowedModels: Type.Array(Type.String()),
  presets: Type.Array(AgentPreset),
});

export const AgentRunBody = Type.Object({
  mode: Type.Union([
    Type.Literal('ask'),
    Type.Literal('plan'),
    Type.Literal('ask_before_edits'),
    Type.Literal('auto_edit'),
    Type.Literal('reviewer'),
    Type.Literal('planner'),
    Type.Literal('editor'),
  ]),
  workspaceId: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  tools: Type.Optional(Type.Array(Type.String())),
});

export const AgentRunParam = Type.Object({ id: Type.String() });

export const AgentRunResponse = Type.Object({
  id: Type.String(),
  workspaceId: Type.Optional(Type.String()),
  mode: Type.String(),
  status: Type.String(),
  model: Type.Optional(Type.String()),
  requestedTools: Type.Array(Type.String()),
  approvedAt: Type.Optional(Type.String()),
});

export const AuditBody = Type.Object({
  type: Type.String(),
  workspaceId: Type.Optional(Type.String()),
  toolName: Type.Optional(Type.String()),
  outcome: Type.Optional(Type.String()),
  metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const AuditResponse = Type.Object({ id: Type.String() });
