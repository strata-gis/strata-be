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
  TASK_QUEUE_DRIVER: Type.Union([Type.Literal('cloud'), Type.Literal('local-test'), Type.Literal('filesystem')], { default: 'local-test' }),
  TASK_QUEUE_PATH: Type.String({ default: '.strata-tasks' }),
  TASK_HANDLER_SECRET: Type.String({ default: 'dev-task-handler-secret', minLength: 16 }),
  GCP_PROJECT_ID: Type.String({ default: '' }),
  CLOUD_TASKS_LOCATION: Type.String({ default: 'europe-west1' }),
  CLOUD_TASKS_QUEUE_NAME: Type.String({ default: 'strata-tasks' }),
  CLOUD_TASKS_HANDLER_BASE_URL: Type.String({ default: 'http://localhost:3001' }),
  CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL: Type.Optional(Type.String()),

  // Data Hub artifacts use a deterministic filesystem adapter in tests/development and GCS in
  // production. Public download links are short-lived and never expose filesystem paths.
  DISCOVERY_SCRATCH_PATH: Type.Optional(Type.String()),
  DISCOVERY_ENABLED: Type.Boolean({ default: false }),
  // Server-side agent jobs (docs/adr/2026-10-13-agent-boundaries.md). Off until explicitly enabled.
  AGENT_JOBS_ENABLED: Type.Boolean({ default: false }),
  REMOTE_RUNNER_ENABLED: Type.Boolean({ default: false }),
  GIS_WORKER_ENABLED: Type.Boolean({ default: false }),
  GIS_WORKER_URL: Type.Optional(Type.String({ minLength: 1 })),
  R3GIS_ENABLED: Type.Boolean({ default: false }),
  AGENT_JOBS_MAX_ACTIVE_PER_USER: Type.Integer({ default: 3, minimum: 1, maximum: 50 }),
  AGENT_JOBS_APPROVAL_TTL_SECONDS: Type.Integer({ default: 86400, minimum: 60 }),
  AGENT_JOBS_ARTIFACT_TTL_SECONDS: Type.Integer({ default: 604800, minimum: 60 }),
  AGENT_JOBS_LLM_TIMEOUT_MS: Type.Integer({ default: 60000, minimum: 1000 }),
  // Comma-separated agent ids to expose (e.g. `screening_vincoli`); empty exposes every shipped agent.
  AGENT_JOBS_AGENTS: Type.String({ default: '' }),
  CLOUD_TASKS_AGENT_QUEUE_NAME: Type.Optional(Type.String({ minLength: 1 })),
  // Development only: drain the local task queue on a timer so async jobs run under `npm run dev`.
  LOCAL_TASK_DRAIN_MS: Type.Integer({ default: 0, minimum: 0 }),
  DATAHUB_STORAGE_DRIVER: Type.Union([Type.Literal('local-test'), Type.Literal('gcs'), Type.Literal('filesystem')], { default: 'local-test' }),
  DATAHUB_LOCAL_STORAGE_PATH: Type.String({ default: '.datahub-artifacts' }),
  DATAHUB_GCS_BUCKET: Type.Optional(Type.String()),
  DATAHUB_ARTIFACT_TTL_SECONDS: Type.Integer({ default: 86400, minimum: 60 }),
  DATAHUB_PUBLIC_BASE_URL: Type.String({ default: 'http://localhost:3001' }),
  // Cloud project saves reuse DATAHUB_STORAGE_DRIVER / DATAHUB_GCS_BUCKET. TTLs apply only to
  // the presigned PUT/GET issued for .qgz versions — they are not a second object store.
  PROJECT_UPLOAD_URL_TTL: Type.Integer({ default: 900, minimum: 60 }),
  PROJECT_DOWNLOAD_URL_TTL: Type.Integer({ default: 3600, minimum: 60 }),
  PROJECT_MAX_LIGHT_BYTES: Type.Integer({ default: 268435456, minimum: 1 }),

  // PDF to DXF sheets. DRAWING_DWG_CONVERTER is a licensed binary (ODA Drawings SDK
  // or Aspose.CAD) invoked as `converter input.dxf output.dwg`. Empty means DXF only.
  DRAWING_MAX_BYTES: Type.Integer({ default: 52_428_800, minimum: 1 }),
  DRAWING_MAX_PAGES: Type.Integer({ default: 20, minimum: 1 }),
  DRAWING_RETENTION_SECONDS: Type.Integer({ default: 604_800, minimum: 60 }),
  DRAWING_VECTOR_CREDITS_PER_PAGE: Type.Integer({ default: 1, minimum: 1 }),
  DRAWING_RASTER_CREDITS_PER_PAGE: Type.Integer({ default: 3, minimum: 1 }),
  DRAWING_WORKER_URL: Type.Optional(Type.String()),
  DRAWING_DWG_CONVERTER: Type.Optional(Type.String()),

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
  /** Shown in HTTP 402 insufficient_credits responses so clients can link to credit purchase. */
  CREDITS_PURCHASE_URL: Type.String({ default: 'https://app.getstrata.org/account/crediti' }),

  // Managed AI gateway upstream. Local/test runs can leave this blank; the gateway then uses the
  // deterministic local adapter while preserving the same accounting and SSE contract. OPENAI_API_KEY
  // is unrelated to the gateway — it is only used by the OpenAI embeddings provider below.
  OPENAI_API_KEY: Type.Optional(Type.String()),
  OPENROUTER_API_KEY: Type.Optional(Type.String()),
  ANTHROPIC_API_KEY: Type.Optional(Type.String()),
  MANAGED_ANTHROPIC_FALLBACK_ENABLED: Type.Boolean({ default: false }),
  MANAGED_ANTHROPIC_DAILY_BUDGET_USD: Type.Number({ default: 2, minimum: 0.01, maximum: 60 }),
  MANAGED_ANTHROPIC_MONTHLY_BUDGET_USD: Type.Number({ default: 60, minimum: 0.01, maximum: 60 }),

  // Managed context/search providers. Tests default to deterministic local adapters; production can
  // opt into upstream services without changing route contracts.
  EMBEDDINGS_PROVIDER: Type.Union(
    [Type.Literal('local-test'), Type.Literal('openai'), Type.Literal('openrouter')],
    { default: 'local-test' },
  ),
  EMBEDDINGS_MODEL: Type.String({ default: 'text-embedding-3-small' }),
  EMBEDDINGS_DIMENSION: Type.Integer({ default: 384, minimum: 1, maximum: 4096 }),
  CHROMA_URL: Type.String({ default: 'http://localhost:38000', minLength: 1 }),
  CHROMA_AUTH_TOKEN: Type.Optional(Type.String({ minLength: 1 })),
  INDEX_VECTOR_STORE: Type.Union([Type.Literal('chroma'), Type.Literal('pgvector')], { default: 'chroma' }),
  WEB_SEARCH_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('brave'), Type.Literal('serper')], { default: 'local-test' }),
  BRAVE_SEARCH_API_KEY: Type.Optional(Type.String()),
  SERPER_API_KEY: Type.Optional(Type.String()),
  // Jina Reader works keyless at a lower rate limit, so the key stays optional even with provider=jina.
  WEB_FETCH_PROVIDER: Type.Union([Type.Literal('local-test'), Type.Literal('jina')], { default: 'local-test' }),
  JINA_API_KEY: Type.Optional(Type.String()),
  AGENT_SESSION_TTL_MS: Type.Integer({ default: 15 * 60_000, minimum: 1_000 }),
  AGENT_SESSION_MAX_AGE_MS: Type.Integer({ default: 4 * 60 * 60_000, minimum: 1_000 }),
  CHAT_RETENTION_DAYS: Type.Integer({ default: 90, minimum: 1, maximum: 3650 }),

  // Public landing feedback → GitHub issue + Frasma Kanban. Optional so the app boots without them;
  // each destination is skipped independently when its secret is missing.
  GITHUB_FEEDBACK_TOKEN: Type.Optional(Type.String({ minLength: 1 })),
  GITHUB_FEEDBACK_REPO: Type.String({ default: 'strata-gis/strata-fe' }),
  FRASMA_API_URL: Type.String({ default: '' }),
  FRASMA_EMAIL: Type.Optional(Type.String({ minLength: 1 })),
  FRASMA_PASSWORD: Type.Optional(Type.String({ minLength: 1 })),
  FRASMA_PROJECT_ID: Type.String({ default: 'cmt8oxgmo000ds601wb7y87yc' }),
});

export type AppConfig = Static<typeof EnvSchema> & {
  isProduction: boolean;
  isTest: boolean;
};

export function createConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = {
    NODE_ENV: env.NODE_ENV,
    AGENT_JOBS_ENABLED: env.AGENT_JOBS_ENABLED,
    REMOTE_RUNNER_ENABLED: env.REMOTE_RUNNER_ENABLED,
    GIS_WORKER_ENABLED: env.GIS_WORKER_ENABLED,
    GIS_WORKER_URL: env.GIS_WORKER_URL,
    R3GIS_ENABLED: env.R3GIS_ENABLED,
    AGENT_JOBS_MAX_ACTIVE_PER_USER: env.AGENT_JOBS_MAX_ACTIVE_PER_USER,
    AGENT_JOBS_APPROVAL_TTL_SECONDS: env.AGENT_JOBS_APPROVAL_TTL_SECONDS,
    AGENT_JOBS_ARTIFACT_TTL_SECONDS: env.AGENT_JOBS_ARTIFACT_TTL_SECONDS,
    AGENT_JOBS_LLM_TIMEOUT_MS: env.AGENT_JOBS_LLM_TIMEOUT_MS,
    AGENT_JOBS_AGENTS: env.AGENT_JOBS_AGENTS,
    CLOUD_TASKS_AGENT_QUEUE_NAME: env.CLOUD_TASKS_AGENT_QUEUE_NAME,
    LOCAL_TASK_DRAIN_MS: env.LOCAL_TASK_DRAIN_MS,
    DISCOVERY_ENABLED: env.DISCOVERY_ENABLED,
    DISCOVERY_SCRATCH_PATH: env.DISCOVERY_SCRATCH_PATH,
    PORT: env.PORT,
    DATABASE_URL: env.DATABASE_URL,
    DIRECT_URL: env.DIRECT_URL,
    JWT_SECRET: env.JWT_SECRET,
    ACCESS_TOKEN_TTL: env.ACCESS_TOKEN_TTL,
    REFRESH_TOKEN_TTL: env.REFRESH_TOKEN_TTL,
    TASK_QUEUE_DRIVER: env.TASK_QUEUE_DRIVER,
    TASK_QUEUE_PATH: env.TASK_QUEUE_PATH,
    TASK_HANDLER_SECRET: env.TASK_HANDLER_SECRET,
    GCP_PROJECT_ID: env.GCP_PROJECT_ID,
    CLOUD_TASKS_LOCATION: env.CLOUD_TASKS_LOCATION,
    CLOUD_TASKS_QUEUE_NAME: env.CLOUD_TASKS_QUEUE_NAME,
    CLOUD_TASKS_HANDLER_BASE_URL: env.CLOUD_TASKS_HANDLER_BASE_URL,
    CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL: env.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL,
    DATAHUB_STORAGE_DRIVER: env.DATAHUB_STORAGE_DRIVER,
    DATAHUB_LOCAL_STORAGE_PATH: env.DATAHUB_LOCAL_STORAGE_PATH,
    DATAHUB_GCS_BUCKET: env.DATAHUB_GCS_BUCKET,
    DATAHUB_ARTIFACT_TTL_SECONDS: env.DATAHUB_ARTIFACT_TTL_SECONDS,
    DATAHUB_PUBLIC_BASE_URL: env.DATAHUB_PUBLIC_BASE_URL,
    PROJECT_UPLOAD_URL_TTL: env.PROJECT_UPLOAD_URL_TTL,
    PROJECT_DOWNLOAD_URL_TTL: env.PROJECT_DOWNLOAD_URL_TTL,
    PROJECT_MAX_LIGHT_BYTES: env.PROJECT_MAX_LIGHT_BYTES,
    DRAWING_MAX_BYTES: env.DRAWING_MAX_BYTES,
    DRAWING_MAX_PAGES: env.DRAWING_MAX_PAGES,
    DRAWING_RETENTION_SECONDS: env.DRAWING_RETENTION_SECONDS,
    DRAWING_VECTOR_CREDITS_PER_PAGE: env.DRAWING_VECTOR_CREDITS_PER_PAGE,
    DRAWING_RASTER_CREDITS_PER_PAGE: env.DRAWING_RASTER_CREDITS_PER_PAGE,
    DRAWING_WORKER_URL: env.DRAWING_WORKER_URL,
    DRAWING_DWG_CONVERTER: env.DRAWING_DWG_CONVERTER,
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
    CREDITS_PURCHASE_URL: env.CREDITS_PURCHASE_URL,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY?.trim(),
    MANAGED_ANTHROPIC_FALLBACK_ENABLED: env.MANAGED_ANTHROPIC_FALLBACK_ENABLED,
    MANAGED_ANTHROPIC_DAILY_BUDGET_USD: env.MANAGED_ANTHROPIC_DAILY_BUDGET_USD,
    MANAGED_ANTHROPIC_MONTHLY_BUDGET_USD: env.MANAGED_ANTHROPIC_MONTHLY_BUDGET_USD,
    EMBEDDINGS_PROVIDER: env.EMBEDDINGS_PROVIDER,
    EMBEDDINGS_MODEL: env.EMBEDDINGS_MODEL,
    EMBEDDINGS_DIMENSION: env.EMBEDDINGS_DIMENSION,
    CHROMA_URL: env.CHROMA_URL,
    CHROMA_AUTH_TOKEN: env.CHROMA_AUTH_TOKEN,
    INDEX_VECTOR_STORE: env.INDEX_VECTOR_STORE,
    WEB_SEARCH_PROVIDER: env.WEB_SEARCH_PROVIDER,
    BRAVE_SEARCH_API_KEY: env.BRAVE_SEARCH_API_KEY,
    SERPER_API_KEY: env.SERPER_API_KEY,
    WEB_FETCH_PROVIDER: env.WEB_FETCH_PROVIDER,
    JINA_API_KEY: env.JINA_API_KEY,
    AGENT_SESSION_TTL_MS: env.AGENT_SESSION_TTL_MS,
    AGENT_SESSION_MAX_AGE_MS: env.AGENT_SESSION_MAX_AGE_MS,
    CHAT_RETENTION_DAYS: env.CHAT_RETENTION_DAYS,
    GITHUB_FEEDBACK_TOKEN: env.GITHUB_FEEDBACK_TOKEN,
    GITHUB_FEEDBACK_REPO: env.GITHUB_FEEDBACK_REPO,
    FRASMA_API_URL: env.FRASMA_API_URL,
    FRASMA_EMAIL: env.FRASMA_EMAIL,
    FRASMA_PASSWORD: env.FRASMA_PASSWORD,
    FRASMA_PROJECT_ID: env.FRASMA_PROJECT_ID,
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
  if (parsed.MANAGED_ANTHROPIC_FALLBACK_ENABLED &&
    (!parsed.OPENROUTER_API_KEY?.trim() || !parsed.ANTHROPIC_API_KEY?.startsWith('sk-ant-api'))) {
    throw new Error('Managed Anthropic fallback requires OpenRouter and a Claude API service key');
  }
  if (parsed.TASK_QUEUE_DRIVER === 'cloud' && parsed.GCP_PROJECT_ID.trim().length === 0) {
    throw new Error('Invalid environment configuration:\n  /GCP_PROJECT_ID: required when TASK_QUEUE_DRIVER=cloud');
  }
  if (parsed.DATAHUB_STORAGE_DRIVER === 'gcs' && !parsed.DATAHUB_GCS_BUCKET) {
    throw new Error('Invalid environment configuration:\n  /DATAHUB_GCS_BUCKET: required when DATAHUB_STORAGE_DRIVER=gcs');
  }
  if (parsed.EMBEDDINGS_PROVIDER === 'openai' && !parsed.OPENAI_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /OPENAI_API_KEY: required when EMBEDDINGS_PROVIDER=openai');
  }
  if (parsed.EMBEDDINGS_PROVIDER === 'openrouter' && !parsed.OPENROUTER_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /OPENROUTER_API_KEY: required when EMBEDDINGS_PROVIDER=openrouter');
  }
  if (parsed.NODE_ENV === 'production' && env.INDEX_VECTOR_STORE === undefined) {
    throw new Error('Invalid environment configuration:\n  /INDEX_VECTOR_STORE: must be explicit in production');
  }
  try {
    const chromaUrl = new URL(parsed.CHROMA_URL);
    if (chromaUrl.protocol !== 'http:' && chromaUrl.protocol !== 'https:') throw new Error('unsupported protocol');
  } catch {
    throw new Error('Invalid environment configuration:\n  /CHROMA_URL: must be an absolute http(s) URL');
  }
  if (parsed.WEB_SEARCH_PROVIDER === 'brave' && !parsed.BRAVE_SEARCH_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /BRAVE_SEARCH_API_KEY: required when WEB_SEARCH_PROVIDER=brave');
  }
  if (parsed.WEB_SEARCH_PROVIDER === 'serper' && !parsed.SERPER_API_KEY) {
    throw new Error('Invalid environment configuration:\n  /SERPER_API_KEY: required when WEB_SEARCH_PROVIDER=serper');
  }
  // @langchain/core ships LangSmith tracing: it would send prompts and job data off the system.
  if (env.LANGSMITH_TRACING === 'true' || env.LANGCHAIN_TRACING_V2 === 'true') {
    throw new Error('LANGSMITH_TRACING / LANGCHAIN_TRACING_V2 must stay off: agent jobs never send traces to LangSmith');
  }
  if (parsed.NODE_ENV === 'production' && parsed.LOCAL_TASK_DRAIN_MS > 0 && parsed.TASK_QUEUE_DRIVER !== 'filesystem') {
    throw new Error('LOCAL_TASK_DRAIN_MS is a development setting and must be 0 in production');
  }
  if (parsed.NODE_ENV === 'production' && parsed.GIS_WORKER_ENABLED && !parsed.GIS_WORKER_URL) {
    throw new Error('Invalid environment configuration:\n  /GIS_WORKER_URL: required when GIS_WORKER_ENABLED=true in production');
  }
  if (parsed.NODE_ENV === 'production' && parsed.GIS_WORKER_URL && !parsed.GIS_WORKER_URL.startsWith('https://')) {
    throw new Error('Invalid environment configuration:\n  /GIS_WORKER_URL: HTTPS is required in production');
  }
  if (parsed.NODE_ENV === 'production' && parsed.DISCOVERY_ENABLED && !parsed.DISCOVERY_SCRATCH_PATH) {
    throw new Error('DISCOVERY_SCRATCH_PATH is required before enabling discovery in production');
  }
  return {
    ...parsed,
    isProduction: parsed.NODE_ENV === 'production',
    isTest: parsed.NODE_ENV === 'test',
  };
}
