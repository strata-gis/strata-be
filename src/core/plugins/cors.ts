import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';

/** Public marketing site; needs browser POST to /v1/feedback. */
export const PRODUCTION_CORS_ORIGINS = [
  'https://getstrata.org',
  'https://www.getstrata.org',
] as const;

/**
 * CORS. The Strata Desktop client authenticates with a Bearer token (not cookies) and is not a
 * browser, so it is unaffected by CORS. Production allowlists the marketing origin so the
 * getstrata.org landing can submit public feedback; other origins stay closed.
 */
export async function registerCors(app: FastifyInstance, config: AppConfig): Promise<void> {
  await app.register(cors, {
    origin: config.isProduction ? [...PRODUCTION_CORS_ORIGINS] : true,
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  });
}
