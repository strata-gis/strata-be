import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { AuthService, RequestMeta } from './auth.service.js';
import {
  ApiTokenListResponse,
  ApiTokenResponse,
  LoginBody,
  LogoutBody,
  LogoutResponse,
  MeResponse,
  MintTokenBody,
  RefreshBody,
  RegisterBody,
  ResourceIdParams,
  SessionListResponse,
  TokensResponse,
} from './auth.schema.js';

const meta = (request: FastifyRequest): RequestMeta => ({
  userAgent: request.headers['user-agent'],
  ip: request.ip,
});

const sensitiveRateLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

export function createAuthRoutes(deps: { authService: AuthService }): FastifyPluginAsync {
  const { authService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post(
      '/register',
      {
        config: sensitiveRateLimit,
        schema: {
          tags: ['auth'],
          summary: 'Register a new account with email and password',
          body: RegisterBody,
          response: { 201: TokensResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const { tokens } = await authService.register(request.body, meta(request));
        return reply.code(201).send(tokens);
      },
    );

    app.post(
      '/login',
      {
        config: sensitiveRateLimit,
        schema: {
          tags: ['auth'],
          summary: 'Log in with email and password',
          body: LoginBody,
          response: { 200: TokensResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const { tokens } = await authService.login(request.body, meta(request));
        return reply.code(200).send(tokens);
      },
    );

    app.post(
      '/refresh',
      {
        schema: {
          tags: ['auth'],
          summary: 'Rotate the refresh token and issue a new access token',
          body: RefreshBody,
          response: { 200: TokensResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const { tokens } = await authService.refresh(request.body.refreshToken, meta(request));
        return reply.code(200).send(tokens);
      },
    );

    app.post(
      '/logout',
      {
        schema: {
          tags: ['auth'],
          summary: 'Revoke a refresh-token session',
          body: LogoutBody,
          response: { 200: LogoutResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.logout(request.body.refreshToken));
      },
    );

    app.post(
      '/logout-all',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'Revoke every refresh-token session for the authenticated user',
          security: [{ bearerAuth: [] }],
          response: { 200: LogoutResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.logoutAll(request.user.id));
      },
    );

    app.get(
      '/sessions',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'List refresh-token sessions for the authenticated user',
          security: [{ bearerAuth: [] }],
          response: { 200: SessionListResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.listSessions(request.user.id));
      },
    );

    app.delete(
      '/sessions/:id',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'Revoke one refresh-token session for the authenticated user',
          security: [{ bearerAuth: [] }],
          params: ResourceIdParams,
          response: { 200: LogoutResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.revokeSession(request.user.id, request.params.id));
      },
    );

    app.post(
      '/token',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'Mint an opaque API/session token for the Strata Desktop or CLI',
          security: [{ bearerAuth: [] }],
          body: MintTokenBody,
          response: { 201: ApiTokenResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        const minted = await authService.mintApiToken(request.user.id, request.body.name);
        return reply.code(201).send(minted);
      },
    );

    app.get(
      '/tokens',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'List opaque desktop/API tokens for the authenticated user',
          security: [{ bearerAuth: [] }],
          response: { 200: ApiTokenListResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.listApiTokens(request.user.id));
      },
    );

    app.delete(
      '/tokens/:id',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'Revoke an opaque desktop/API token for the authenticated user',
          security: [{ bearerAuth: [] }],
          params: ResourceIdParams,
          response: { 200: LogoutResponse, ...errorResponses },
        },
      },
      async (request, reply) => {
        return reply.code(200).send(await authService.revokeApiToken(request.user.id, request.params.id));
      },
    );

    app.get(
      '/me',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['auth'],
          summary: 'Get the authenticated user',
          security: [{ bearerAuth: [] }],
          response: { 200: MeResponse, ...errorResponses },
        },
      },
      async (request) => request.user,
    );
  };
}
