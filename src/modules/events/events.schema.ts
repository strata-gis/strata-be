import { Type } from 'typebox';

export const EventItem = Type.Object({
  type: Type.String(),
  provider: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  tokens: Type.Optional(Type.Integer()),
  toolName: Type.Optional(Type.String()),
  installId: Type.Optional(Type.String()),
  metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const EventsBody = Type.Object({
  events: Type.Array(EventItem, { minItems: 1, maxItems: 100 }),
});

export const EventsResponse = Type.Object({
  accepted: Type.Integer(),
});
