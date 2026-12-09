import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { ErrorResponse, errorResponses } from '../../core/schemas.js';
import type { FeedbackService } from './feedback.service.js';
import { FeedbackBody, FeedbackResponse } from './feedback.schema.js';

const publicRateLimit = { rateLimit: { max: 5, timeWindow: '1 minute' } };

export function createFeedbackRoutes(deps: { feedbackService: FeedbackService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.post(
      '/feedback',
      {
        config: publicRateLimit,
        schema: {
          tags: ['feedback'],
          summary: 'Submit public landing feedback (email required). Creates a Frasma task and a GitHub issue.',
          body: FeedbackBody,
          response: {
            200: FeedbackResponse,
            204: Type.Null(),
            ...errorResponses,
          },
        },
      },
      async (request, reply) => {
        const website = request.body.website?.trim() ?? '';
        if (website.length > 0) {
          return reply.code(204).send(null);
        }
        return deps.feedbackService.submit({
          email: request.body.email.trim(),
          title: request.body.title,
          description: request.body.description,
          source: request.body.source ?? 'scrivici',
        });
      },
    );
  };
}
