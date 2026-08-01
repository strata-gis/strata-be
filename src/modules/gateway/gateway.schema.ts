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
  system: Type.Optional(Type.String({ maxLength: 131_072 })),
  messages: Type.Array(GatewayMessage, { minItems: 1, maxItems: 128 }),
  tools: Type.Optional(Type.Array(Type.Unknown())),
  max_tokens: Type.Optional(Type.Integer({ minimum: 1, maximum: 32_768 })),
  agent_mode: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
  agentClientSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' })),
  workspaceId: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  // OpenRouter uses this to keep a multi-turn agent on one backend. It is
  // intentionally separate from the optional cloud-persistence sessionId.
  session_id: Type.Optional(Type.String({ minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9._:-]+$' })),
  persist: Type.Optional(Type.Boolean()),
}, {
  additionalProperties: false,
  description: 'Managed chat request. Body max 8 MiB; at most 4 normalized JPEG/PNG/WebP base64 images, 1.5 MiB each and 5 MiB total. Remote image URLs are forbidden.',
});

export const GatewayResponse = Type.Unknown();
