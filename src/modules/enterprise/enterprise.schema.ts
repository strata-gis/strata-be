import { Type } from 'typebox';

export const OrgBody = Type.Object({
  name: Type.String({ minLength: 1 }),
  policy: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
}, { additionalProperties: false });
export const OrgParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const OrgMemberParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  memberId: Type.String({ minLength: 1 }),
});
export const OrgPolicyBody = Type.Object({ policy: Type.Record(Type.String(), Type.Unknown()) }, { additionalProperties: false });
export const OrgMemberBody = Type.Object({
  email: Type.String({ pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', maxLength: 254 }),
  role: Type.Optional(Type.Union([Type.Literal('admin'), Type.Literal('member')])),
}, { additionalProperties: false });
export const OrgSeatsBody = Type.Object({ seatsLimit: Type.Integer({ minimum: 1 }) }, { additionalProperties: false });
export const OrgCreditsBody = Type.Object({ pooledCredits: Type.Integer({ minimum: 0 }) }, { additionalProperties: false });
export const OrgSsoBody = Type.Object({
  ssoEnabled: Type.Boolean(),
  samlEntityId: Type.Optional(Type.String()),
  scimEnabled: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export const OrgResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  policy: Type.Optional(Type.Unknown()),
  seatsLimit: Type.Integer(),
  pooledCredits: Type.Integer(),
  sso: Type.Unknown(),
});
export const OrgsResponse = Type.Object({ items: Type.Array(OrgResponse) });
export const OrgMemberResponse = Type.Object({
  id: Type.String(),
  userId: Type.String(),
  email: Type.String(),
  role: Type.String(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
export const OrgMembersResponse = Type.Object({ items: Type.Array(OrgMemberResponse) });
export const OrgRemoveMemberResponse = Type.Object({ success: Type.Boolean() });
export const OrgAuditEvent = Type.Object({
  id: Type.String(),
  userId: Type.Union([Type.String(), Type.Null()]),
  workspaceId: Type.Union([Type.String(), Type.Null()]),
  type: Type.String(),
  toolName: Type.Union([Type.String(), Type.Null()]),
  outcome: Type.Union([Type.String(), Type.Null()]),
  metadata: Type.Unknown(),
  createdAt: Type.String(),
});
export const OrgAuditExportResponse = Type.Object({ items: Type.Array(OrgAuditEvent) });
