import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { CreditsService } from './credits.service.js';
import { BalanceResponse, LedgerQuery, LedgerResponse } from './credits.schema.js';

/**
 * Credits HTTP surface (B1): balance + paginated ledger for the authenticated account. The internal
 * hold/settle/release/grant API is not exposed over HTTP — it is consumed by the gateway (B2),
 * billing (C) and the credits-grant worker.
 */
export function createCreditsRoutes(deps: { creditsService: CreditsService }): FastifyPluginAsync {
  const { creditsService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get(
      '/balance',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['credits'],
          summary: 'Get the authenticated account credit balance',
          security: [{ bearerAuth: [] }],
          response: { 200: BalanceResponse, ...errorResponses },
        },
      },
      async (request) => creditsService.getBalance(request.user.id),
    );

    app.get(
      '/ledger',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['credits'],
          summary: 'List credit ledger entries (newest first, cursor-paginated)',
          security: [{ bearerAuth: [] }],
          querystring: LedgerQuery,
          response: { 200: LedgerResponse, ...errorResponses },
        },
      },
      async (request) =>
        creditsService.getLedger(request.user.id, {
          cursor: request.query.cursor,
          limit: request.query.limit ?? 20,
        }),
    );
  };
}
