import { Type } from 'typebox';

export const ApiKeyBody = Type.Object({
  name: Type.Optional(Type.String()),
  scopes: Type.Array(Type.String(), { minItems: 1 }),
}, { additionalProperties: false });
export const ApiKeyParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const ApiKeyResponse = Type.Object({
  id: Type.String(),
  token: Type.Optional(Type.String()),
  tokenPrefix: Type.String(),
  name: Type.Optional(Type.String()),
  scopes: Type.Array(Type.String()),
});
export const ApiKeysResponse = Type.Object({ items: Type.Array(ApiKeyResponse) });
export const ApiKeyRevokeResponse = Type.Object({ success: Type.Boolean() });

export const RunBody = Type.Object({
  workspaceId: Type.String({ minLength: 1, maxLength: 64 }),
  kind: Type.String(),
  maxCredits: Type.Integer({ minimum: 1, maximum: 100000 }),
  payload: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  scheduleAt: Type.Optional(Type.String({ format: 'date-time' })),
  requiresApproval: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export const RunParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const RunResponse = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  agentJobId: Type.String(),
  kind: Type.String(),
  status: Type.String(),
  result: Type.Optional(Type.Unknown()),
});
