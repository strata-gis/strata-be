import { Type } from 'typebox';

export const WorkspaceBody = Type.Object({
  fingerprint: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  settings: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const WorkspacePatchBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1 })),
  settings: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const WorkspaceParams = Type.Object({ id: Type.String() });

export const WorkspaceResponse = Type.Object({
  id: Type.String(),
  fingerprint: Type.String(),
  name: Type.String(),
  settings: Type.Optional(Type.Unknown()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const WorkspacesResponse = Type.Object({ items: Type.Array(WorkspaceResponse) });

export const SessionBody = Type.Object({
  id: Type.String(),
  title: Type.Optional(Type.String()),
  agent: Type.Optional(Type.String()),
  messageCount: Type.Optional(Type.Integer()),
  contentOptIn: Type.Optional(Type.Boolean()),
});

export const SessionsBody = Type.Object({ sessions: Type.Array(SessionBody) });
export const SessionsResponse = Type.Object({ items: Type.Array(SessionBody) });
