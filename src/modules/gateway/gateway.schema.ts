import { Type } from 'typebox';

export const GatewayMessage = Type.Object({
  role: Type.String(),
  // String or content-block array. Not a Type.Union: Fastify's AJV coerceTypes unwraps 1-element
  // arrays while trying the string branch and then rejects both, 400-ing every single-block message.
  content: Type.Unsafe<string | unknown[]>(Type.Unknown()),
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
  workspaceId: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  // OpenRouter uses this to keep a multi-turn agent on one backend. It is
  // intentionally separate from the optional cloud-persistence sessionId.
  session_id: Type.Optional(Type.String({ minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9._:-]+$' })),
  persist: Type.Optional(Type.Boolean()),
});

export const GatewayResponse = Type.Unknown();
