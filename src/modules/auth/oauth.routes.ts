import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { OAuthService } from './oauth.service.js';
import { renderTokenPage } from './oauth.service.js';
import { OAuthCallbackBody, OAuthCallbackQuery, ProviderParams } from './oauth.schema.js';

/**
 * OAuth social-login routes (B0.2). Mounted under /v1/auth/oauth.
 * - GET /:provider           → 302 to the provider authorization URL (CSRF/PKCE state stored in Postgres)
 * - GET /:provider/callback  → Google redirect (query params), renders the paste-token page
 * - POST /:provider/callback → Apple redirect (form_post body), renders the paste-token page
 */
export function createOAuthRoutes(deps: { oauthService: OAuthService }): FastifyPluginAsync {
  const { oauthService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get(
      '/:provider',
      {
        schema: {
          tags: ['auth'],
          summary: 'Start the OAuth flow — redirects (302) to the provider',
          params: ProviderParams,
          response: { ...errorResponses },
        },
      },
      async (request, reply) => {
        const url = await oauthService.start(request.params.provider);
        return reply.redirect(url, 302);
      },
    );

    app.get(
      '/:provider/callback',
      {
        schema: {
          tags: ['auth'],
          summary: 'OAuth callback (Google) — returns an HTML page with the session token to paste',
          params: ProviderParams,
          querystring: OAuthCallbackQuery,
          response: { ...errorResponses },
        },
      },
      async (request, reply) => {
        const result = await oauthService.handleCallback(request.params.provider, request.query);
        // HTML body — outside the JSON error-envelope union inferred from `response`.
        return reply.type('text/html').send(renderTokenPage(result) as never);
      },
    );

    app.post(
      '/:provider/callback',
      {
        schema: {
          tags: ['auth'],
          summary: 'OAuth callback (Apple form_post) — returns an HTML page with the session token',
          params: ProviderParams,
          body: OAuthCallbackBody,
          response: { ...errorResponses },
        },
      },
      async (request, reply) => {
        const result = await oauthService.handleCallback(request.params.provider, request.body);
        // HTML body — outside the JSON error-envelope union inferred from `response`.
        return reply.type('text/html').send(renderTokenPage(result) as never);
      },
    );
  };
}
