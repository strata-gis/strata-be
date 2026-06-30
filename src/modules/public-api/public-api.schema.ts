import { Type } from 'typebox';

export const ApiKeyBody = Type.Object({
  name: Type.Optional(Type.String()),
  scopes: Type.Array(Type.String(), { minItems: 1 }),
});
export const ApiKeyResponse = Type.Object({
  id: Type.String(),
  token: Type.Optional(Type.String()),
  tokenPrefix: Type.String(),
  name: Type.Optional(Type.String()),
  scopes: Type.Array(Type.String()),
});
export const ApiKeysResponse = Type.Object({ items: Type.Array(ApiKeyResponse) });

export const RunBody = Type.Object({
  kind: Type.String(),
  payload: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export const RunParams = Type.Object({ id: Type.String() });
export const RunResponse = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  status: Type.String(),
  result: Type.Optional(Type.Unknown()),
});
