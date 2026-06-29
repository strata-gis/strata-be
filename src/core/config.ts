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
