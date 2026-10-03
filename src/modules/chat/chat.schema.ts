import { Type } from 'typebox';

export const WorkspaceParams = Type.Object({ id: Type.String({ minLength: 1 }) });

export const SessionParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  sessionId: Type.String({ minLength: 1 }),
});

export const MessageRole = Type.Union([
  Type.Literal('user'),
  Type.Literal('assistant'),
  Type.Literal('tool'),
  Type.Literal('system'),
]);

export const MessageSource = Type.Union([
  Type.Literal('client'),
  Type.Literal('gateway'),
  Type.Literal('audit'),
]);

// additionalProperties:false is load-bearing: extra keys would smuggle arbitrary
// payloads past the contentOptIn gate into the persisted toolCalls JSON.
export const ToolCallItem = Type.Object({
  name: Type.String({ maxLength: 200 }),
  toolUseId: Type.Optional(Type.String({ maxLength: 200 })),
  outcome: Type.Optional(Type.Union([Type.Literal('requested'), Type.Literal('ok'), Type.Literal('error'), Type.Literal('denied')])),
  isMutating: Type.Boolean(),
}, { additionalProperties: false });

export const MessageBody = Type.Object({
  id: Type.String({ minLength: 1 }),
  sequence: Type.Integer({ minimum: 0 }),
  role: MessageRole,
  source: MessageSource,
  model: Type.Optional(Type.String()),
  provider: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
  requestId: Type.Optional(Type.String()),
  tokensIn: Type.Optional(Type.Integer({ minimum: 0 })),
  tokensOut: Type.Optional(Type.Integer({ minimum: 0 })),
  stopReason: Type.Optional(Type.String()),
  outcome: Type.Optional(Type.Union([Type.Literal('ok'), Type.Literal('error'), Type.Literal('aborted')])),
  errorCode: Type.Optional(Type.String()),
  latencyMs: Type.Optional(Type.Integer({ minimum: 0 })),
  toolCalls: Type.Optional(Type.Array(ToolCallItem)),
  content: Type.Optional(Type.String()),
  contentBlocks: Type.Optional(Type.Array(Type.Unknown())),
}, { additionalProperties: false });

export const MessagesBody = Type.Object({
  messages: Type.Array(MessageBody, { minItems: 1, maxItems: 100 }),
}, { additionalProperties: false });

export const MessageResponse = Type.Object({
  id: Type.String(),
  sequence: Type.Integer(),
  role: MessageRole,
  source: MessageSource,
  model: Type.Optional(Type.String()),
  provider: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
  requestId: Type.Optional(Type.String()),
  tokensIn: Type.Optional(Type.Integer()),
  tokensOut: Type.Optional(Type.Integer()),
  stopReason: Type.Optional(Type.String()),
  outcome: Type.Optional(Type.String()),
  errorCode: Type.Optional(Type.String()),
  latencyMs: Type.Optional(Type.Integer()),
  toolCalls: Type.Optional(Type.Array(ToolCallItem)),
  content: Type.Optional(Type.String()),
  contentBlocks: Type.Optional(Type.Array(Type.Unknown())),
  createdAt: Type.String(),
});

export const MessagesResponse = Type.Object({
  sessionId: Type.String(),
  items: Type.Array(MessageResponse),
  hasMore: Type.Boolean(),
});

export const MessagesQuery = Type.Object({
  afterSequence: Type.Optional(Type.Integer({ minimum: -1 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});

export const ConversationIdParams = Type.Object({
  sessionId: Type.String({ minLength: 1 }),
});

export const ConversationsQuery = Type.Object({
  cursor: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

export const StaffConversationsQuery = Type.Object({
  from: Type.Optional(Type.String({ format: 'date-time' })),
  to: Type.Optional(Type.String({ format: 'date-time' })),
  outcome: Type.Optional(Type.String()),
  q: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  cursor: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

export const ConversationSummary = Type.Object({
  id: Type.String(),
  sessionId: Type.String(),
  workspaceId: Type.String(),
  title: Type.Optional(Type.String()),
  messageCount: Type.Integer(),
  updatedAt: Type.String(),
  lastOutcome: Type.Optional(Type.String()),
});

export const ConversationsResponse = Type.Object({
  items: Type.Array(ConversationSummary),
  nextCursor: Type.Optional(Type.String()),
});

export const StaffConversationSummary = Type.Intersect([
  ConversationSummary,
  Type.Object({
    email: Type.String(),
    tier: Type.Optional(Type.String()),
  }),
]);

export const StaffConversationsResponse = Type.Object({
  items: Type.Array(StaffConversationSummary),
  nextCursor: Type.Optional(Type.String()),
});

export const StaffConversationDetail = Type.Intersect([
  StaffConversationSummary,
  Type.Object({
    items: Type.Array(MessageResponse),
    hasMore: Type.Boolean(),
  }),
]);
