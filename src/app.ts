import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import formbody from '@fastify/formbody';
import Stripe from 'stripe';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Redis } from 'ioredis';
import type { AppConfig } from './core/config.js';
import type { Database } from './core/prisma.js';
import type { BillingWebhookJob, Queues } from './core/queue.js';
import { createAppError } from './core/errors.js';
import { createHealthRoutes } from './core/health.routes.js';
import { registerCors } from './core/plugins/cors.js';
import { registerErrorHandler } from './core/plugins/error-handler.js';
import { registerRateLimit } from './core/plugins/rate-limit.js';
import { registerSwagger } from './core/plugins/swagger.js';
import { createAccountRepository } from './modules/account/account.repository.js';
import { createAccountRoutes } from './modules/account/account.routes.js';
import { createAccountService } from './modules/account/account.service.js';
import { createAuthGuard } from './modules/auth/auth.guard.js';
import { createAuthRepository } from './modules/auth/auth.repository.js';
import { createAuthRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createOAuthRegistry, type OAuthRegistry } from './modules/auth/oauth.providers.js';
import { createOAuthRoutes } from './modules/auth/oauth.routes.js';
import { createOAuthService } from './modules/auth/oauth.service.js';
import { createCreditsRepository } from './modules/credits/credits.repository.js';
import { createCreditsRoutes } from './modules/credits/credits.routes.js';
import { createCreditsService } from './modules/credits/credits.service.js';
import { createFeatureFlagsRepository } from './modules/feature-flags/feature-flags.repository.js';
import { createFeatureFlagsRoutes } from './modules/feature-flags/feature-flags.routes.js';
import { createFeatureFlagsService } from './modules/feature-flags/feature-flags.service.js';
import { createBillingRepository } from './modules/billing/billing.repository.js';
import { createBillingRoutes } from './modules/billing/billing.routes.js';
import { createBillingService } from './modules/billing/billing.service.js';
import type { AccessTokenPayload } from './modules/auth/auth.types.js';

export interface AppDeps {
  config: AppConfig;
  prisma: Database;
  redis: Redis;
  /** Test seam: inject a fake OAuth provider registry so callbacks never hit Google/Apple. */
  oauthRegistry?: OAuthRegistry;
  /** Queues for async work (billing webhooks). Injected by server.ts; omitted in most tests. */
  queues?: Queues;
  /** Test seam: inject a fake Stripe client (or null to force "not configured"). */
  stripe?: Stripe | null;
  /** Test seam: override how verified webhook events are dispatched (e.g. process inline). */
  onWebhookEnqueue?: (job: BillingWebhookJob) => Promise<void>;
}

function buildLoggerOptions(config: AppConfig) {
  if (config.isTest) {
    return false;
  }
  if (config.isProduction) {
    return { level: 'info' };
  }
  return {
    level: 'debug',
    transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
  };
}

/**
 * Builds and wires the Fastify app. Dependencies are injected (functional DI) so integration
 * tests can construct an app against an isolated database. Plugins are registered on the root
 * instance; routes are child plugins that inherit the JWT and `authenticate` decorators.
 */
export async function createApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, prisma, redis } = deps;

  const app = Fastify({ logger: buildLoggerOptions(config) }).withTypeProvider<TypeBoxTypeProvider>();

  registerErrorHandler(app);
  await registerCors(app, config);
  await registerSwagger(app);
  await registerRateLimit(app, redis);
  // Apple posts its OAuth callback as application/x-www-form-urlencoded — Fastify needs this parser.
  await app.register(formbody);
  await app.register(jwt, {
    secret: config.JWT_SECRET,
    sign: { expiresIn: config.ACCESS_TOKEN_TTL },
  });

  const authRepository = createAuthRepository(prisma);
  const authService = createAuthService({
    repo: authRepository,
    config,
    signAccessToken: (payload: AccessTokenPayload) => app.jwt.sign(payload),
  });
  const accountService = createAccountService({ repo: createAccountRepository(prisma) });
  const oauthService = createOAuthService({
    authService,
    repo: authRepository,
    redis,
    registry: deps.oauthRegistry ?? createOAuthRegistry(config),
  });
  const creditsService = createCreditsService({ repo: createCreditsRepository(prisma), prisma });
  const featureFlagsService = createFeatureFlagsService({ repo: createFeatureFlagsRepository(prisma) });

  const stripe =
    deps.stripe !== undefined ? deps.stripe : config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null;
  const enqueueWebhook =
    deps.onWebhookEnqueue ??
    (deps.queues
      ? async (job: BillingWebhookJob): Promise<void> => {
          await deps.queues!.billingWebhooks.add('billing-webhook', job);
        }
      : async (): Promise<void> => {
          throw createAppError({ code: 'billing_unavailable', statusCode: 503, message: 'Billing queue unavailable' });
        });
  const billingService = createBillingService({
    repo: createBillingRepository(prisma),
    stripe,
    config,
    enqueueWebhook,
  });

  app.decorate('authenticate', createAuthGuard(authService));

  await app.register(createHealthRoutes({ prisma, redis }));
  await app.register(createAuthRoutes({ authService }), { prefix: '/v1/auth' });
  await app.register(createOAuthRoutes({ oauthService }), { prefix: '/v1/auth/oauth' });
  await app.register(createAccountRoutes({ accountService }), { prefix: '/v1/account' });
  await app.register(createCreditsRoutes({ creditsService }), { prefix: '/v1/credits' });
  await app.register(createFeatureFlagsRoutes({ featureFlagsService }), { prefix: '/v1' });
  await app.register(createBillingRoutes({ billingService }), { prefix: '/v1/billing' });

  await app.ready();
  return app;
}
