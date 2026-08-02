import { Type, type Static } from 'typebox';
import { TierSchema } from '../../core/schemas.js';

const EmailSchema = Type.String({
  pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$',
  maxLength: 254,
  description: 'User email address',
});

const PasswordSchema = Type.String({ minLength: 8, maxLength: 200 });

export const RegisterBody = Type.Object(
  { email: EmailSchema, password: PasswordSchema },
  { $id: 'RegisterBody', additionalProperties: false },
);

export const LoginBody = Type.Object(
  { email: EmailSchema, password: PasswordSchema },
  { $id: 'LoginBody', additionalProperties: false },
);

export const RefreshBody = Type.Object(
  { refreshToken: Type.String({ minLength: 1 }) },
  { $id: 'RefreshBody', additionalProperties: false },
);

export const LogoutBody = Type.Object(
  { refreshToken: Type.String({ minLength: 1 }) },
  { $id: 'LogoutBody', additionalProperties: false },
);

export const MintTokenBody = Type.Object(
  { name: Type.Optional(Type.String({ maxLength: 100 })) },
  { $id: 'MintTokenBody', additionalProperties: false },
);

export const ResourceIdParams = Type.Object(
  { id: Type.String({ minLength: 1 }) },
  { $id: 'AuthResourceIdParams', additionalProperties: false },
);

export const TokensResponse = Type.Object(
  {
    accessToken: Type.String(),
    refreshToken: Type.String(),
    tokenType: Type.Literal('Bearer'),
    expiresIn: Type.Integer({ description: 'Access-token lifetime in seconds' }),
  },
  { $id: 'TokensResponse' },
);

export const ApiTokenResponse = Type.Object(
  {
    id: Type.String(),
    token: Type.String({ description: 'Raw token — shown once; store via setPlanSessionToken()' }),
    tokenPrefix: Type.String(),
    name: Type.Union([Type.String(), Type.Null()]),
  },
  { $id: 'ApiTokenResponse' },
);

export const ApiTokenMetadataResponse = Type.Object(
  {
    id: Type.String(),
    tokenPrefix: Type.String(),
    name: Type.Union([Type.String(), Type.Null()]),
    lastUsedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    expiresAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    revokedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    createdAt: Type.String({ format: 'date-time' }),
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { $id: 'ApiTokenMetadataResponse' },
);

export const ApiTokenListResponse = Type.Object(
  { tokens: Type.Array(ApiTokenMetadataResponse) },
  { $id: 'ApiTokenListResponse' },
);

export const SessionMetadataResponse = Type.Object(
  {
    id: Type.String(),
    userAgent: Type.Union([Type.String(), Type.Null()]),
    ip: Type.Union([Type.String(), Type.Null()]),
    expiresAt: Type.String({ format: 'date-time' }),
    revokedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    createdAt: Type.String({ format: 'date-time' }),
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { $id: 'SessionMetadataResponse' },
);

export const SessionListResponse = Type.Object(
  { sessions: Type.Array(SessionMetadataResponse) },
  { $id: 'SessionListResponse' },
);

export const MeResponse = Type.Object(
  {
    id: Type.String(),
    email: Type.String(),
    tier: TierSchema,
    status: Type.Union([Type.Literal('ACTIVE'), Type.Literal('SUSPENDED')]),
    role: Type.Union([Type.Literal('USER'), Type.Literal('STAFF'), Type.Literal('ADMIN')]),
  },
  { $id: 'MeResponse' },
);

export const LogoutResponse = Type.Object({ success: Type.Boolean() }, { $id: 'LogoutResponse' });

export type RegisterBody = Static<typeof RegisterBody>;
export type LoginBody = Static<typeof LoginBody>;
export type RefreshBody = Static<typeof RefreshBody>;
export type LogoutBody = Static<typeof LogoutBody>;
export type MintTokenBody = Static<typeof MintTokenBody>;
export type ResourceIdParams = Static<typeof ResourceIdParams>;
