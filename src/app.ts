import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Redis } from 'ioredis';
import type { AppConfig } from './core/config.js';
import type { Database } from './core/prisma.js';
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
import type { AccessTokenPayload } from './modules/auth/auth.types.js';

export interface AppDeps {
  config: AppConfig;
  prisma: Database;
  redis: Redis;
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
  await app.register(jwt, {
    secret: config.JWT_SECRET,
    sign: { expiresIn: config.ACCESS_TOKEN_TTL },
  });

  const authService = createAuthService({
    repo: createAuthRepository(prisma),
    config,
    signAccessToken: (payload: AccessTokenPayload) => app.jwt.sign(payload),
  });
  const accountService = createAccountService({ repo: createAccountRepository(prisma) });

  app.decorate('authenticate', createAuthGuard(authService));

  await app.register(createHealthRoutes({ prisma, redis }));
  await app.register(createAuthRoutes({ authService }), { prefix: '/v1/auth' });
  await app.register(createAccountRoutes({ accountService }), { prefix: '/v1/account' });

  await app.ready();
  return app;
}
