import { Type, type Static } from 'typebox';

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) => Type.Union([schema, Type.Null()]);
const Json = Type.Record(Type.String(), Type.Unknown());

export const AgentJobStatusView = Type.Union(['queued', 'running', 'awaiting_approval', 'succeeded', 'partial', 'failed', 'cancelled', 'expired']
  .map((status) => Type.Literal(status)));

export const AgentJobView = Type.Object({
  id: Type.String(),
  agentId: Type.String(),
  agentVersion: Type.Integer(),
  executorKind: Type.Union([Type.Literal('server'), Type.Literal('device'), Type.Literal('gis_worker')]),
  status: AgentJobStatusView,
  terminal: Type.Boolean(),
  phase: Type.String(),
  progress: Type.Object({ done: Type.Integer(), total: Type.Integer() }),
  approval: Nullable(Type.Object({ gate: Type.String(), question: Type.String(), details: Json, expiresAt: Nullable(Type.String()) })),
  budget: Type.Object({ maxCredits: Type.Integer(), spentCredits: Type.Integer(), reservedCredits: Type.Integer() }),
  lastSeq: Type.Integer(),
  error: Nullable(Type.Object({ code: Type.String() })),
  context: Type.Object({
    origin: Type.String(),
    chatSessionId: Nullable(Type.String()),
    clientSessionId: Nullable(Type.String()),
    workspaceId: Type.String(),
  }),
  createdAt: Type.String(),
  startedAt: Nullable(Type.String()),
  finishedAt: Nullable(Type.String()),
});
export type AgentJobView = Static<typeof AgentJobView>;

export const CreateAgentJobResponse = Type.Intersect([AgentJobView, Type.Object({ replayed: Type.Boolean() })]);

export const AgentJobListResponse = Type.Object({ items: Type.Array(AgentJobView), nextCursor: Nullable(Type.String()) });

export const AgentJobEventView = Type.Object({ seq: Type.Integer(), type: Type.String(), at: Type.String(), label: Type.String(), data: Json });
export type AgentJobEventView = Static<typeof AgentJobEventView>;

export const AgentJobEventsResponse = Type.Object({
  jobId: Type.String(),
  status: AgentJobStatusView,
  terminal: Type.Boolean(),
  events: Type.Array(AgentJobEventView),
  nextAfterSeq: Type.Integer(),
  hasMore: Type.Boolean(),
});

export const AgentJobReviewView = Type.Object({ id: Type.String(), reviewerId: Type.String(), reviewerRole: Type.String(),
  motivation: Type.String(), decision: Type.String(), diff: Json, createdAt: Type.String() });
export const AgentJobReviewsResponse = Type.Object({ items: Type.Array(AgentJobReviewView) });

export const AgentJobArtifactView = Type.Object({
  name: Type.String(),
  role: Type.String(),
  format: Type.String(),
  contentType: Type.String(),
  sizeBytes: Type.Integer(),
  sha256: Type.String(),
  expiresAt: Type.String(),
  downloadUrl: Nullable(Type.String()),
  expired: Type.Boolean(),
});
export type AgentJobArtifactView = Static<typeof AgentJobArtifactView>;

/** Same seven fields the desktop requires on verified artifacts (datahub/trees). */
export const AgentJobProvenance = Type.Object({
  sourceId: Type.String(),
  endpointId: Type.String(),
  sourceName: Type.String(),
  serviceUri: Type.String(),
  license: Type.String(),
  attribution: Type.String(),
  trustLevel: Type.String(),
});

export const AgentJobResultView = Type.Object({
  jobId: Type.String(),
  agentId: Type.String(),
  status: AgentJobStatusView,
  summary: Type.String(),
  summarySource: Type.String(),
  metrics: Json,
  citations: Type.Array(Type.Object({ id: Type.String(), label: Type.String() })),
  artifacts: Type.Array(AgentJobArtifactView),
  provenance: AgentJobProvenance,
  decisionCase: Json,
  disclaimer: Type.String(),
});
export type AgentJobResultView = Static<typeof AgentJobResultView>;

export const AgentDefinitionView = Type.Object({
  id: Type.String(),
  version: Type.Integer(),
  title: Type.String(),
  description: Type.String(),
  inputSchema: Json,
  maxCredits: Type.Integer(),
  gates: Type.Array(Type.Object({ id: Type.String(), title: Type.String() })),
  phases: Type.Array(Type.Object({ id: Type.String(), label: Type.String() })),
  deadlineSeconds: Type.Integer(),
});
export const AgentDefinitionsResponse = Type.Object({ items: Type.Array(AgentDefinitionView) });

export const AgentJobQuoteResponse = Type.Object({
  agentId: Type.String(),
  maxCredits: Type.Integer(),
  breakdown: Type.Object({ flat: Type.Integer(), llm: Type.Integer() }),
  gates: Type.Array(Type.String()),
  affordable: Type.Boolean(),
  availableCredits: Type.Integer(),
});
export type AgentJobQuoteResponse = Static<typeof AgentJobQuoteResponse>;
