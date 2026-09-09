import { Type } from 'typebox';

const ModeRequirements = Type.Object({ file: Type.Array(Type.String()), service: Type.Array(Type.String()) });
export const CandidateResponse = Type.Object({
  id: Type.String(), key: Type.String(), datasetId: Type.String(), title: Type.String(),
  distribution: Type.Object({ id: Type.String(), url: Type.String(), protocol: Type.String() }, { additionalProperties: true }),
  modes: Type.Array(Type.Union([Type.Literal('file'), Type.Literal('service'), Type.Literal('reference')])),
  requirements: Type.Array(Type.String()),
  verificationPolicy: Type.Optional(Type.String()),
  content: Type.Optional(Type.Object({
    kind: Type.Union([Type.Literal('vector'), Type.Literal('raster'), Type.Literal('service'), Type.Literal('table'), Type.Literal('mixed'), Type.Literal('unknown')]),
    status: Type.Union([Type.Literal('identified'), Type.Literal('unverified'), Type.Literal('rejected')]),
    reason: Type.String(), bytesRead: Type.Integer({ minimum: 0 }),
  })),
  spatialStatus: Type.Optional(Type.Union([Type.Literal('covered'), Type.Literal('partial'), Type.Literal('incompatible'), Type.Literal('unknown')])),
  spatialEvidence: Type.Optional(Type.Array(Type.Object({ kind: Type.String(), value: Type.String(), source: Type.Optional(Type.String()) }))),
  observationPeriod: Type.Optional(Type.Object({ start: Type.Optional(Type.String()), end: Type.Optional(Type.String()) })),
  metadataUpdatedAt: Type.Optional(Type.String()),
  eligibleRequirementsByMode: Type.Optional(ModeRequirements),
}, { additionalProperties: true });
