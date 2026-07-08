import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { ChatService } from './chat.service.js';
import { MessagesBody, MessagesQuery, MessagesResponse, SessionParams } from './chat.schema.js';

export function createChatRoutes(deps: { chatService: ChatService }): FastifyPluginAsync {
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
  };
}
