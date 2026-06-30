import { Type } from 'typebox';

export const OrgBody = Type.Object({
  name: Type.String({ minLength: 1 }),
  policy: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export const OrgParams = Type.Object({ id: Type.String() });
export const OrgPolicyBody = Type.Object({ policy: Type.Record(Type.String(), Type.Unknown()) });
export const OrgResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  policy: Type.Optional(Type.Unknown()),
});
export const OrgsResponse = Type.Object({ items: Type.Array(OrgResponse) });
