import { Type } from 'typebox';

export const WorkspaceBody = Type.Object({
  fingerprint: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  settings: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
}, { additionalProperties: false });

export const WorkspacePatchBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1 })),
  settings: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
}, { additionalProperties: false });

export const WorkspaceParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const WorkspaceMemberParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  memberId: Type.String({ minLength: 1 }),
});

export const WorkspaceResponse = Type.Object({
  id: Type.String(),
  fingerprint: Type.String(),
  name: Type.String(),
  settings: Type.Optional(Type.Unknown()),
  role: Type.Union([Type.Literal('owner'), Type.Literal('member'), Type.Literal('viewer')]),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const WorkspacesResponse = Type.Object({ items: Type.Array(WorkspaceResponse) });

const WorkspaceMemberRole = Type.Union([Type.Literal('member'), Type.Literal('viewer')]);

export const WorkspaceMemberBody = Type.Object({
  email: Type.String({ pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', maxLength: 254 }),
  role: Type.Optional(WorkspaceMemberRole),
}, { additionalProperties: false });

export const WorkspaceMemberResponse = Type.Object({
  id: Type.String(),
  userId: Type.Union([Type.String(), Type.Null()]),
  email: Type.Union([Type.String(), Type.Null()]),
  role: WorkspaceMemberRole,
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const WorkspaceMembersResponse = Type.Object({ items: Type.Array(WorkspaceMemberResponse) });
export const WorkspaceRemoveMemberResponse = Type.Object({ success: Type.Boolean() });
export const WorkspaceDeleteResponse = Type.Object({ status: Type.Literal('deleting'), jobId: Type.String() });

export const SessionBody = Type.Object({
  id: Type.String(),
  title: Type.Optional(Type.String()),
  agent: Type.Optional(Type.String()),
  messageCount: Type.Optional(Type.Integer()),
  contentOptIn: Type.Optional(Type.Boolean()),
  content: Type.Optional(Type.Never()),
  messages: Type.Optional(Type.Never()),
  prompt: Type.Optional(Type.Never()),
  response: Type.Optional(Type.Never()),
  geometry: Type.Optional(Type.Never()),
  coordinates: Type.Optional(Type.Never()),
}, { additionalProperties: false });

export const SessionsBody = Type.Object({ sessions: Type.Array(SessionBody) }, { additionalProperties: false });
export const SessionsResponse = Type.Object({ items: Type.Array(SessionBody) });
