import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';

export const WebFetchBody = Type.Intersect([
  Type.Object({
    url: Type.String({ minLength: 1, maxLength: 2048 }),
    maxTokens: Type.Optional(Type.Integer({ minimum: 100, maximum: 8000 })),
  }),
  ManagedToolContext,
]);

export const WebFetchResponse = Type.Object({
  tool: Type.Literal('web_fetch'),
  url: Type.String(),
  title: Type.String(),
  content: Type.String({ description: 'Page content converted to markdown' }),
  truncated: Type.Boolean(),
  creditsCharged: Type.Integer(),
});
