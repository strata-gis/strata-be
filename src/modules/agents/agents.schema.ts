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
  mcpTools: Type.Optional(Type.Array(Type.Object({
    name: Type.String(),
    description: Type.String(),
    inputSchema: Type.Record(Type.String(), Type.Unknown()),
    mutating: Type.Boolean(),
    serverId: Type.String(),
    enabled: Type.Boolean(),
  }))),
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
  tools: Type.Optional(Type.Array(Type.String(), {
    description: 'Ignored. requestedTools are derived from the agent preset ∩ account tier (desktop 1.4.2 compat).',
  })),
  clientSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' })),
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
  clientSessionId: Type.Optional(Type.String()),
  expiresAt: Type.Optional(Type.String()),
  completedAt: Type.Optional(Type.String()),
  revokedAt: Type.Optional(Type.String()),
});

export const AgentSessionBody = Type.Object({
  clientSessionId: Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' }),
});

export const AgentSessionResponse = Type.Object({ expiresAt: Type.String() });
