import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';

/**
 * Environment-driven configuration. Validated and type-coerced at startup; fails fast on
 * missing/invalid values so misconfiguration never reaches request handling.
 */
const EnvSchema = Type.Object({
  NODE_ENV: Type.Union(
    [Type.Literal('development'), Type.Literal('test'), Type.Literal('production')],
    { default: 'development' },
  ),
  PORT: Type.Integer({ default: 3001, minimum: 1, maximum: 65535 }),
  DATABASE_URL: Type.String({ minLength: 1 }),
  DIRECT_URL: Type.String({ minLength: 1 }),
  REDIS_URL: Type.String({ minLength: 1 }),
  JWT_SECRET: Type.String({ minLength: 16 }),
  ACCESS_TOKEN_TTL: Type.Integer({ default: 900, minimum: 60 }),
  REFRESH_TOKEN_TTL: Type.Integer({ default: 2592000, minimum: 3600 }),

  // OAuth social login (B0.2). All optional so the app boots without OAuth configured; the
  // OAuth service raises `provider_not_configured` at request time for an unconfigured provider.
  OAUTH_BASE_URL: Type.String({ default: 'http://localhost:3001' }),
  GOOGLE_CLIENT_ID: Type.Optional(Type.String()),
  GOOGLE_CLIENT_SECRET: Type.Optional(Type.String()),
  APPLE_CLIENT_ID: Type.Optional(Type.String()),
  APPLE_TEAM_ID: Type.Optional(Type.String()),
  APPLE_KEY_ID: Type.Optional(Type.String()),
  APPLE_PRIVATE_KEY: Type.Optional(Type.String()),

  // Stripe billing (B1 Milestone 2). Optional so the app boots without billing configured; the
  // billing service raises `billing_not_configured` at request time when a secret is missing.
  STRIPE_SECRET_KEY: Type.Optional(Type.String()),
  STRIPE_WEBHOOK_SECRET: Type.Optional(Type.String()),
  BILLING_SUCCESS_URL: Type.String({ default: 'http://localhost:3001/billing/success' }),
  BILLING_CANCEL_URL: Type.String({ default: 'http://localhost:3001/billing/cancel' }),
});

export type AppConfig = Static<typeof EnvSchema> & {
  isProduction: boolean;
  isTest: boolean;
};

export function createConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = {
    NODE_ENV: env.NODE_ENV,
    PORT: env.PORT,
    DATABASE_URL: env.DATABASE_URL,
    DIRECT_URL: env.DIRECT_URL,
    REDIS_URL: env.REDIS_URL,
    JWT_SECRET: env.JWT_SECRET,
    ACCESS_TOKEN_TTL: env.ACCESS_TOKEN_TTL,
    REFRESH_TOKEN_TTL: env.REFRESH_TOKEN_TTL,
    OAUTH_BASE_URL: env.OAUTH_BASE_URL,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    APPLE_CLIENT_ID: env.APPLE_CLIENT_ID,
    APPLE_TEAM_ID: env.APPLE_TEAM_ID,
    APPLE_KEY_ID: env.APPLE_KEY_ID,
    APPLE_PRIVATE_KEY: env.APPLE_PRIVATE_KEY,
    STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET,
    BILLING_SUCCESS_URL: env.BILLING_SUCCESS_URL,
    BILLING_CANCEL_URL: env.BILLING_CANCEL_URL,
  };

  const withDefaults = Value.Default(EnvSchema, raw);
  const converted = Value.Convert(EnvSchema, withDefaults);

  if (!Value.Check(EnvSchema, converted)) {
    const errors = [...Value.Errors(EnvSchema, converted)]
      .map((e) => `  ${e.instancePath || '/'}: ${e.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${errors}`);
  }

  const parsed = converted as Static<typeof EnvSchema>;
  return {
    ...parsed,
    isProduction: parsed.NODE_ENV === 'production',
    isTest: parsed.NODE_ENV === 'test',
  };
}
