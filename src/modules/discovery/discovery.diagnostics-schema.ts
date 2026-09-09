import { Type } from 'typebox';

const Count = Type.Integer({ minimum: 0 });
// Historical and queued plans may have no diagnostics yet; known fields remain documented.
export const DiscoveryDiagnosticsResponse = Type.Partial(Type.Object({
  catalogRecords: Count, matched: Count, incompatible: Count, duplicates: Count, verified: Count, usable: Count,
  webQueries: Count, webPages: Count, registryVerificationLimit: Count, probeBytesRead: Count,
  stopReason: Type.String(), verificationLimitReached: Type.Boolean(), catalogsIncomplete: Type.Boolean(),
  exclusions: Type.Array(Type.Object({ key: Type.String(), stage: Type.String(), reason: Type.String() })),
  excludedEndpoints: Type.Array(Type.Object({ sourceId: Type.String(), endpointId: Type.String(), url: Type.String(), reason: Type.String() })),
  harvests: Type.Array(Type.Object({ endpointId: Type.String(), result: Type.Optional(Type.Unknown()), error: Type.Optional(Type.String()) })),
  http: Type.Object({ requests: Count, responseMs: Count, failedResponses: Count, receivedSocketBytes: Count }),
}, { additionalProperties: true }));
