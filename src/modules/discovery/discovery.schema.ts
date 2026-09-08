import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';

const Workflow = Type.Union([
  Type.Literal('inquadramento'),
  Type.Literal('verde_urbano'),
  Type.Literal('vincoli'),
  Type.Literal('fotovoltaico'),
  Type.Literal('forestale'),
]);

const Bbox = Type.Tuple([
  Type.Number({ minimum: -180, maximum: 180 }),
  Type.Number({ minimum: -90, maximum: 90 }),
  Type.Number({ minimum: -180, maximum: 180 }),
  Type.Number({ minimum: -90, maximum: 90 }),
]);

export const DiscoveryBriefSchema = Type.Object({
  comune: Type.Optional(Type.String()),
  territory: Type.Optional(Type.String()),
  bbox: Type.Optional(Bbox),
  targetCrs: Type.String(),
  workflow: Workflow,
  layerTypes: Type.Array(Type.String()),
  trustedOnly: Type.Boolean(),
});

export const DiscoveryResolveBody = Type.Intersect([
  Type.Object({
    intent: Type.String({ minLength: 1, maxLength: 4_000 }),
    bbox: Type.Optional(Bbox),
    territory: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    workflow: Type.Optional(Workflow),
    trustedOnly: Type.Optional(Type.Boolean()),
  }),
  ManagedToolContext,
]);

export const DiscoveryResolveResponse = Type.Object({
  tool: Type.Literal('discovery_resolve'),
  status: Type.Union([Type.Literal('ready'), Type.Literal('needs_clarification')]),
  brief: Type.Optional(DiscoveryBriefSchema),
  missing: Type.Array(Type.String()),
  questions: Type.Array(Type.Object({
    id: Type.String(),
    prompt: Type.String(),
  })),
  creditsCharged: Type.Integer(),
});

export const DiscoveryRunBody = Type.Intersect([
  Type.Object({ brief: DiscoveryBriefSchema }),
  ManagedToolContext,
]);

export const DiscoveryRunResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  format: Type.Literal('zip'),
  createdAt: Type.String(),
});

export const DiscoveryIdParams = Type.Object({ id: Type.String({ minLength: 1 }) });

export const DiscoveryJobResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  error: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  finishedAt: Type.Union([Type.String(), Type.Null()]),
  artifact: Type.Union([
    Type.Object({
      id: Type.String(),
      format: Type.String(),
      sizeBytes: Type.String(),
      sha256: Type.String(),
      version: Type.Integer(),
      expiresAt: Type.String(),
      createdAt: Type.String(),
      downloadUrl: Type.String(),
    }),
    Type.Null(),
  ]),
  provenance: Type.Object({
    sourceId: Type.String(),
    endpointId: Type.String(),
    sourceName: Type.String(),
    serviceUri: Type.String(),
    license: Type.String(),
    attribution: Type.String(),
    trustLevel: Type.String(),
  }),
  brief: DiscoveryBriefSchema,
  layers: Type.Array(Type.Object({
    title: Type.String(),
    trustLevel: Type.String(),
    format: Type.String(),
    childJobId: Type.String(),
  })),
});
