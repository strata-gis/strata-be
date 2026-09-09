import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';
import { DiscoveryBriefSchema } from './discovery.schema.js';
import { CandidateResponse } from './discovery.candidate-schema.js';
import { DiscoveryDiagnosticsResponse } from './discovery.diagnostics-schema.js';
const Json = Type.Record(Type.String(), Type.Unknown());
export const DiscoveryPlanBody = Type.Intersect([Type.Object({ brief: DiscoveryBriefSchema,
  maxCredits: Type.Optional(Type.Integer({ minimum: 0, maximum: 20, default: 20 })) }), ManagedToolContext]);
export const DiscoverySelectedRunBody = Type.Intersect([Type.Object({
  brief: Type.Optional(DiscoveryBriefSchema), // Legacy requests reach the explicit 409 migration response.
  planId: Type.Optional(Type.String()), planVersion: Type.Optional(Type.Integer({ minimum: 1 })),
  maxCredits: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000 })),
  selection: Type.Optional(Type.Array(Type.Object({ candidateId: Type.String(),
    mode: Type.Union([Type.Literal('file'), Type.Literal('service')]),
    allowUnverifiedContent: Type.Optional(Type.Boolean({ default: false })),
    maxBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_147_483_648 })) }), { minItems: 1, maxItems: 48 })),
}), ManagedToolContext]);
export const DiscoveryPlanResponse = Type.Object({
  decisionCase: Json,
  id: Type.String(), version: Type.Integer(), status: Type.String(), phase: Type.String(), brief: DiscoveryBriefSchema,
  profile: Json, coverage: Json, candidates: Type.Array(CandidateResponse), budget: Json, limits: Json,
  diagnostics: DiscoveryDiagnosticsResponse,
  steps: Type.Array(Json), error: Type.Union([Type.String(), Type.Null()]), cancelRequested: Type.Boolean(),
  createdAt: Type.String(), expiresAt: Type.String(),
});
export const DiscoverySelectedRunResponse = Type.Object({ id: Type.String(), status: Type.String(), format: Type.Literal('zip'), createdAt: Type.Optional(Type.String()) });
export const DiscoveryCancelResponse = Type.Object({ id: Type.String(), cancelRequested: Type.Boolean(), status: Type.String() });
