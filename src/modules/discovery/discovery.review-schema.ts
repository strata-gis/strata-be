import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';
export const DiscoveryReviewBody = Type.Intersect([Type.Object({
  planVersion: Type.Integer({ minimum: 1 }), reason: Type.String({ minLength: 1, maxLength: 4000 }),
  evidence: Type.Optional(Type.Array(Type.Object({ sourceRef: Type.String({ maxLength: 2048 }), description: Type.String({ maxLength: 2000 }) }), { maxItems: 48 })),
  corrections: Type.Optional(Type.Array(Type.Object({ candidateId: Type.String(),
    requirements: Type.Array(Type.String({ maxLength: 80 }), { maxItems: 16 }) }), { maxItems: 48 })),
  selection: Type.Optional(Type.Array(Type.Object({ candidateId: Type.String(),
    mode: Type.Union([Type.Literal('file'), Type.Literal('service')]) }), { minItems: 1, maxItems: 48 })),
  outcome: Type.Optional(Type.Object({ status: Type.Union([Type.Literal('SUCCEEDED'), Type.Literal('PARTIAL'), Type.Literal('FAILED')]),
    checks: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: 4096 })),
    importedLayers: Type.Optional(Type.Integer({ minimum: 0, maximum: 4096 })), rejectedLayers: Type.Optional(Type.Integer({ minimum: 0, maximum: 4096 })),
    error: Type.Optional(Type.String({ maxLength: 4000 })), coverage: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    reprojectionPerformed: Type.Boolean(), rasterClipPerformed: Type.Boolean(),
  })),
}), ManagedToolContext]);
export const DiscoveryReviewResponse = Type.Object({ id: Type.String(), planId: Type.String(), planVersion: Type.Integer(),
  decision: Type.Record(Type.String(), Type.Unknown()), createdAt: Type.String() });
