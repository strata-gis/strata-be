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
  JWT_SECRET: Type.String({ minLength: 16 }),
  ACCESS_TOKEN_TTL: Type.Integer({ default: 900, minimum: 60 }),
  REFRESH_TOKEN_TTL: Type.Integer({ default: 2592000, minimum: 3600 }),

  // Async task dispatch. Local tests use an in-process adapter that calls the same HTTP task
  // handlers via fastify.inject(); production uses Google Cloud Tasks HTTP targets.
  TASK_QUEUE_DRIVER: Type.Union([Type.Literal('cloud'), Type.Literal('local-test')], { default: 'local-test' }),
  TASK_HANDLER_SECRET: Type.String({ default: 'dev-task-handler-secret', minLength: 16 }),
  GCP_PROJECT_ID: Type.String({ default: '' }),
  CLOUD_TASKS_LOCATION: Type.String({ default: 'europe-west1' }),
  CLOUD_TASKS_QUEUE_NAME: Type.String({ default: 'strata-tasks' }),
  CLOUD_TASKS_HANDLER_BASE_URL: Type.String({ default: 'http://localhost:3001' }),
  CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL: Type.Optional(Type.String()),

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

  // Managed AI gateway upstream. Local/test runs can leave this blank; the gateway then uses the
  // deterministic local adapter while preserving the same accounting and SSE contract. OPENAI_API_KEY
  // is unrelated to the gateway — it is only used by the OpenAI embeddings provider below.
  OPENAI_API_KEY: Type.Optional(Type.String()),
  OPENROUTER_API_KEY: Type.Optional(Type.String()),
  MANAGED_PLAN_UPSTREAM_MODEL: Type.Optional(Type.String()),

  // Managed context/search providers. Tests default to deterministic local adapters; production can
  // opt into upstream services without changing route contracts.
  EMBEDDINGS_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('openai')], { default: 'local-test' }),
  EMBEDDINGS_MODEL: Type.String({ default: 'text-embedding-3-small' }),
  EMBEDDINGS_DIMENSION: Type.Integer({ default: 384, minimum: 1, maximum: 4096 }),
  WEB_SEARCH_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('brave'), Type.Literal('serper')], { default: 'local-test' }),
  BRAVE_SEARCH_API_KEY: Type.Optional(Type.String()),
  SERPER_API_KEY: Type.Optional(Type.String()),
  // Jina Reader works keyless at a lower rate limit, so the key stays optional even with provider=jina.
  WEB_FETCH_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('jina')], { default: 'local-test' }),
  JINA_API_KEY: Type.Optional(Type.String()),

  // Cloud project storage ("save project to cloud"). local-test signs URLs against an in-process
  // fake bucket (no network); gcs signs V4 presigned URLs against a Google Cloud Storage bucket
  // (EU region for data residency), reusing the same GCP credentials as Cloud Tasks. The backend
  // never proxies bytes — it only issues short-lived presigned PUT/GET URLs.
  STORAGE_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('gcs')], { default: 'local-test' }),
  STORAGE_BUCKET: Type.String({ default: '' }),
  STORAGE_UPLOAD_URL_TTL: Type.Integer({ default: 900, minimum: 60, maximum: 3600 }), // presigned PUT expiry (s)
  STORAGE_DOWNLOAD_URL_TTL: Type.Integer({ default: 3600, minimum: 60, maximum: 86400 }), // presigned GET expiry (s)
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
    JWT_SECRET: env.JWT_SECRET,
    ACCESS_TOKEN_TTL: env.ACCESS_TOKEN_TTL,
    REFRESH_TOKEN_TTL: env.REFRESH_TOKEN_TTL,
    TASK_QUEUE_DRIVER: env.TASK_QUEUE_DRIVER,
    TASK_HANDLER_SECRET: env.TASK_HANDLER_SECRET,
    GCP_PROJECT_ID: env.GCP_PROJECT_ID,
    CLOUD_TASKS_LOCATION: env.CLOUD_TASKS_LOCATION,
    CLOUD_TASKS_QUEUE_NAME: env.CLOUD_TASKS_QUEUE_NAME,
    CLOUD_TASKS_HANDLER_BASE_URL: env.CLOUD_TASKS_HANDLER_BASE_URL,
    CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL: env.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL,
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
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    MANAGED_PLAN_UPSTREAM_MODEL: env.MANAGED_PLAN_UPSTREAM_MODEL,
    EMBEDDINGS_PROVIDER: env.EMBEDDINGS_PROVIDER,
    EMBEDDINGS_MODEL: env.EMBEDDINGS_MODEL,
    EMBEDDINGS_DIMENSION: env.EMBEDDINGS_DIMENSION,
    WEB_SEARCH_PROVIDER: env.WEB_SEARCH_PROVIDER,
    BRAVE_SEARCH_API_KEY: env.BRAVE_SEARCH_API_KEY,
    SERPER_API_KEY: env.SERPER_API_KEY,
    WEB_FETCH_PROVIDER: env.WEB_FETCH_PROVIDER,
    JINA_API_KEY: env.JINA_API_KEY,
    STORAGE_PROVIDER: env.STORAGE_PROVIDER,
    STORAGE_BUCKET: env.STORAGE_BUCKET,
    STORAGE_UPLOAD_URL_TTL: env.STORAGE_UPLOAD_URL_TTL,
    STORAGE_DOWNLOAD_URL_TTL: env.STORAGE_DOWNLOAD_URL_TTL,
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
  if (parsed.TASK_QUEUE_DRIVER === 'cloud' && parsed.GCP_PROJECT_ID.trim().length === 0) {
    throw new Error('Invalid environment configuration:\n  /GCP_PROJECT_ID: required when TASK_QUEUE_DRIVER=cloud');
  }
  if (parsed.EMBEDDINGS_PROVIDER === 'openai' && !parsed.OPENAI_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /OPENAI_API_KEY: required when EMBEDDINGS_PROVIDER=openai');
  }
  if (parsed.WEB_SEARCH_PROVIDER === 'brave' && !parsed.BRAVE_SEARCH_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /BRAVE_SEARCH_API_KEY: required when WEB_SEARCH_PROVIDER=brave');
  }
  if (parsed.WEB_SEARCH_PROVIDER === 'serper' && !parsed.SERPER_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /SERPER_API_KEY: required when WEB_SEARCH_PROVIDER=serper');
  }
  if (parsed.STORAGE_PROVIDER === 'gcs' && parsed.STORAGE_BUCKET.trim().length === 0) {
    throw new Error('Invalid environment configuration:\n  /STORAGE_BUCKET: required when STORAGE_PROVIDER=gcs');
  }
  return {
    ...parsed,
    isProduction: parsed.NODE_ENV === 'production',
    isTest: parsed.NODE_ENV === 'test',
  };
}
