import { Type } from 'typebox';
export const DiscoveryContentResponse = Type.Object({
  kind: Type.Union([Type.Literal('vector'), Type.Literal('raster'), Type.Literal('service'), Type.Literal('table'), Type.Literal('mixed'), Type.Literal('unknown')]),
  status: Type.Union([Type.Literal('identified'), Type.Literal('unverified'), Type.Literal('rejected')]),
  reason: Type.String(), bytesRead: Type.Integer({ minimum: 0 }),
  hasUnlinkedTables: Type.Optional(Type.Boolean()),
});
export const DiscoveryCandidateResultResponse = Type.Object({
  candidateId: Type.String(), key: Type.String(), title: Type.String(), mode: Type.Union([Type.Literal('file'), Type.Literal('service')]),
  status: Type.Union([Type.Literal('SUCCEEDED'), Type.Literal('PARTIAL'), Type.Literal('FAILED'), Type.Literal('CANCELLED')]),
  transferredBytes: Type.Integer({ minimum: 0 }), creditsCharged: Type.Integer({ minimum: 0 }), acquiredAt: Type.String(),
  issues: Type.Array(Type.String()), inspections: Type.Array(Type.Record(Type.String(), Type.Unknown())),
  files: Type.Array(Type.Object({ name: Type.String(), storagePath: Type.String(), sha256: Type.String(), sizeBytes: Type.Integer({ minimum: 0 }) })),
  content: Type.Optional(DiscoveryContentResponse),
  wfs: Type.Optional(Type.Object({ numberMatched: Type.Optional(Type.Integer({ minimum: 0 })), featureCount: Type.Integer({ minimum: 0 }), pages: Type.Integer({ minimum: 0 }),
    filterNativeCrs: Type.Optional(Type.String()), filterEnvelope: Type.Optional(Type.Array(Type.Number(), { minItems: 4, maxItems: 4 })),
    envelopeOnlyFeatures: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: true })),
}, { additionalProperties: true });
