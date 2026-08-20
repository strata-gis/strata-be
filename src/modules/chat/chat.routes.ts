import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { preHandlerAsyncHookHandler } from 'fastify';
import { errorResponses } from '../../core/schemas.js';
import type { ChatService } from './chat.service.js';
import {
  ConversationIdParams,
  ConversationsQuery,
  ConversationsResponse,
  MessagesBody,
  MessagesQuery,
  MessagesResponse,
  SessionParams,
  StaffConversationDetail,
  StaffConversationsQuery,
  StaffConversationsResponse,
} from './chat.schema.js';

export function createChatRoutes(deps: {
  chatService: ChatService;
  requireStaff: preHandlerAsyncHookHandler;
}): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.put('/workspaces/:id/sessions/:sessionId/messages', {
      preHandler: app.authenticate,
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        params: SessionParams,
        body: MessagesBody,
        response: { 200: MessagesResponse, ...errorResponses },
      },
    }, async (request) =>
      deps.chatService.putMessages(request.user, request.params.id, request.params.sessionId, request.body.messages),
    );

    app.get('/workspaces/:id/sessions/:sessionId/messages', {
      preHandler: app.authenticate,
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        params: SessionParams,
        querystring: MessagesQuery,
        response: { 200: MessagesResponse, ...errorResponses },
      },
    }, async (request) =>
      deps.chatService.listMessages(request.user, request.params.id, request.params.sessionId, request.query),
    );

    app.get('/me/conversations', {
      preHandler: app.authenticate,
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        querystring: ConversationsQuery,
        response: { 200: ConversationsResponse, ...errorResponses },
      },
    }, async (request) => deps.chatService.listMyConversations(request.user, request.query));

    app.get('/me/conversations/:sessionId/messages', {
      preHandler: app.authenticate,
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        params: ConversationIdParams,
        querystring: MessagesQuery,
        response: { 200: MessagesResponse, ...errorResponses },
      },
    }, async (request) =>
      deps.chatService.listMyMessages(request.user, request.params.sessionId, request.query),
    );

    app.get('/staff/conversations', {
      preHandler: [app.authenticate, deps.requireStaff],
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        querystring: StaffConversationsQuery,
        response: { 200: StaffConversationsResponse, ...errorResponses },
      },
    }, async (request) => deps.chatService.listStaffConversations(request.query));

    app.get('/staff/conversations/:sessionId', {
      preHandler: [app.authenticate, deps.requireStaff],
      schema: {
        tags: ['chat'],
        security: [{ bearerAuth: [] }],
        params: ConversationIdParams,
        querystring: MessagesQuery,
        response: { 200: StaffConversationDetail, ...errorResponses },
      },
    }, async (request) =>
      deps.chatService.getStaffConversation(request.params.sessionId, request.query),
    );
  };
}
