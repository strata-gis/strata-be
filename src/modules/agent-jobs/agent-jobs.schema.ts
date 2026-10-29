import { Type, type Static } from 'typebox';

export const AgentJobIdParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) });

export const AgentJobContextBody = Type.Object({
  workspaceId: Type.String({ minLength: 1, maxLength: 64 }),
  chatSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  clientSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  agentRunId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  agentMode: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
}, { additionalProperties: false });
export type AgentJobContextBody = Static<typeof AgentJobContextBody>;

export const AgentJobQuoteBody = Type.Object({
  agentId: Type.String({ minLength: 1, maxLength: 60 }),
  input: Type.Record(Type.String(), Type.Unknown()),
}, { additionalProperties: false });
export type AgentJobQuoteBody = Static<typeof AgentJobQuoteBody>;

export const CreateAgentJobBody = Type.Object({
  agentId: Type.String({ minLength: 1, maxLength: 60 }),
  executorKind: Type.Optional(Type.Union([Type.Literal('SERVER'), Type.Literal('DEVICE'), Type.Literal('GIS_WORKER')], { default: 'SERVER' })),
  input: Type.Record(Type.String(), Type.Unknown()),
  /** Hard spending cap accepted by the user; must cover the quoted maximum. */
  maxCredits: Type.Integer({ minimum: 1, maximum: 100_000 }),
  context: AgentJobContextBody,
}, { additionalProperties: false });
export type CreateAgentJobBody = Static<typeof CreateAgentJobBody>;

export const AgentJobListQuery = Type.Object({
  workspaceId: Type.String({ minLength: 1, maxLength: 64 }),
  status: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('terminal'), Type.Literal('all')], { default: 'all' })),
  chatSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  clientSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, default: 20 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
});
export type AgentJobListQuery = Static<typeof AgentJobListQuery>;

export const AgentJobEventsQuery = Type.Object({
  after_seq: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
  wait_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 12, default: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, default: 50 })),
});
export type AgentJobEventsQuery = Static<typeof AgentJobEventsQuery>;

export const AgentJobApproveBody = Type.Object({
  gate: Type.String({ minLength: 1, maxLength: 60 }),
  decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  motivation: Type.String({ minLength: 3, maxLength: 2000 }),
  diff: Type.Record(Type.String(), Type.Unknown()),
}, { additionalProperties: false });
export type AgentJobApproveBody = Static<typeof AgentJobApproveBody>;
