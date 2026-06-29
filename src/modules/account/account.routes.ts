import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { AccountService } from './account.service.js';
import { ProfileResponse, UpdateProfileBody } from './account.schema.js';

export function createAccountRoutes(deps: { accountService: AccountService }): FastifyPluginAsync {
  const { accountService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get(
      '/profile',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['account'],
          summary: 'Get the authenticated account profile',
          security: [{ bearerAuth: [] }],
          response: { 200: ProfileResponse, ...errorResponses },
        },
      },
      async (request) => accountService.getProfile(request.user.id),
    );

    app.patch(
      '/profile',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['account'],
          summary: 'Update the authenticated account profile',
          security: [{ bearerAuth: [] }],
          body: UpdateProfileBody,
          response: { 200: ProfileResponse, ...errorResponses },
        },
      },
      async (request) => accountService.updateProfile(request.user.id, request.body),
    );
  };
}
