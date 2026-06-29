import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';

/**
 * CORS. The Strata Desktop client authenticates with a Bearer token (not cookies) and is not a
 * browser, so it is unaffected by CORS. In production, browser origins (a future web dashboard)
 * must be allowlisted explicitly; we default to closed there and open in dev/test.
 */
export async function registerCors(app: FastifyInstance, config: AppConfig): Promise<void> {
  await app.register(cors, {
    origin: config.isProduction ? false : true,
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  });
}
