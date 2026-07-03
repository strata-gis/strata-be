import { Type } from 'typebox';

export const GatewayMessage = Type.Object({
  role: Type.String(),
  content: Type.Union([Type.String(), Type.Array(Type.Unknown())]),
});

export const GatewayBody = Type.Object({
  model: Type.String({ default: 'managed-plan' }),
  stream: Type.Boolean({ default: true }),
  system: Type.Optional(Type.String()),
  messages: Type.Array(GatewayMessage, { minItems: 1 }),
  tools: Type.Optional(Type.Array(Type.Unknown())),
  max_tokens: Type.Optional(Type.Integer()),
  agent_mode: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
});

export const GatewayResponse = Type.Unknown();
