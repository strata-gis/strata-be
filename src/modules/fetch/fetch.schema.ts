import { Type } from 'typebox';

export const WebFetchBody = Type.Object({
  url: Type.String({ minLength: 1, maxLength: 2048 }),
  maxTokens: Type.Optional(Type.Integer({ minimum: 100, maximum: 8000 })),
});

export const WebFetchResponse = Type.Object({
  tool: Type.Literal('web_fetch'),
  url: Type.String(),
  title: Type.String(),
  content: Type.String({ description: 'Page content converted to markdown' }),
  truncated: Type.Boolean(),
  creditsCharged: Type.Integer(),
});
