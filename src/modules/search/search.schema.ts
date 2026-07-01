import { Type } from 'typebox';

export const WebSearchBody = Type.Object({
  query: Type.String({ minLength: 1 }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
});

export const WebSearchItem = Type.Object({
  title: Type.String(),
  url: Type.String(),
  snippet: Type.String(),
  publishedAt: Type.Optional(Type.String()),
});

export const WebSearchResponse = Type.Object({
  tool: Type.Literal('web_search'),
  items: Type.Array(WebSearchItem),
});
