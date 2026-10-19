import { Type } from 'typebox';

export const ManagedToolContext = Type.Object({
  agent_mode: Type.Optional(Type.String()),
  agentMode: Type.Optional(Type.String()),
  agentRunId: Type.Optional(Type.String()),
  agentClientSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' })),
  workspaceId: Type.Optional(Type.String()),
  /** Desktop conversation id (sent by newer desktops); links server-side agent jobs to a chat. */
  chatSessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
});

export const WebSearchBody = Type.Intersect([
  Type.Object({
    query: Type.String({ minLength: 1 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
  }),
  ManagedToolContext,
]);

export const WebSearchItem = Type.Object({
  title: Type.String(),
  url: Type.String(),
  snippet: Type.String(),
  publishedAt: Type.Optional(Type.String()),
});

export const WebSearchResponse = Type.Object({
  tool: Type.Literal('web_search'),
  items: Type.Array(WebSearchItem),
  creditsCharged: Type.Integer(),
});

export const CatalogSearchBody = Type.Intersect([
  Type.Object({
    query: Type.String({ minLength: 1 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    trustedOnly: Type.Optional(Type.Boolean()),
    territory: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    bbox: Type.Optional(Type.Tuple([
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
    ])),
  }),
  ManagedToolContext,
]);

export const CatalogSearchItem = Type.Object({
  title: Type.String(),
  url: Type.String(),
  snippet: Type.String(),
  sourceHost: Type.String(),
  trustLevel: Type.Union([Type.Literal('official'), Type.Literal('known_catalog'), Type.Literal('unknown')]),
  format: Type.Optional(Type.String()),
  license: Type.Optional(Type.String()),
  attribution: Type.Optional(Type.String()),
  serviceUri: Type.Optional(Type.String()),
  sourceId: Type.Optional(Type.String()),
  endpointId: Type.Optional(Type.String()),
  catalogRecordId: Type.Optional(Type.String()),
  typeName: Type.Optional(Type.String()),
  registryFirst: Type.Optional(Type.Boolean()),
  reason: Type.String(),
  publishedAt: Type.Optional(Type.String()),
});

export const CatalogSearchResponse = Type.Object({
  tool: Type.Literal('catalog_search'),
  items: Type.Array(CatalogSearchItem),
  creditsCharged: Type.Integer(),
});
