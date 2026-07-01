import { Type } from 'typebox';

export const GatewayMessage = Type.Object({
  role: Type.String(),
  content: Type.String(),
});

export const GatewayBody = Type.Object({
  model: Type.String({ default: 'managed-plan' }),
  stream: Type.Boolean({ default: true }),
  messages: Type.Array(GatewayMessage, { minItems: 1 }),
  tools: Type.Optional(Type.Array(Type.Unknown())),
  max_tokens: Type.Optional(Type.Integer()),
  agent_mode: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
});

export const GatewayResponse = Type.Object({
  type: Type.Literal('message'),
  content: Type.String(),
  usage: Type.Object({ input_tokens: Type.Integer(), output_tokens: Type.Integer() }),
});
