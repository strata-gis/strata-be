import { Type, type Static } from 'typebox';

/** Path param restricting the provider to the supported set. */
export const ProviderParams = Type.Object(
  { provider: Type.Union([Type.Literal('google'), Type.Literal('apple')]) },
  { $id: 'OAuthProviderParams' },
);

/** Google redirects back via GET with these query params. */
export const OAuthCallbackQuery = Type.Object(
  {
    code: Type.Optional(Type.String()),
    state: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
  },
  { $id: 'OAuthCallbackQuery', additionalProperties: true },
);

/** Apple posts the callback as form-urlencoded; `user` (JSON) is present only on first consent. */
export const OAuthCallbackBody = Type.Object(
  {
    code: Type.Optional(Type.String()),
    state: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
    user: Type.Optional(Type.String()),
  },
  { $id: 'OAuthCallbackBody', additionalProperties: true },
);

export type ProviderParams = Static<typeof ProviderParams>;
export type OAuthCallbackQuery = Static<typeof OAuthCallbackQuery>;
export type OAuthCallbackBody = Static<typeof OAuthCallbackBody>;
