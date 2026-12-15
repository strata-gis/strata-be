import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Value } from 'typebox/value';
import { badRequest } from '../../core/errors.js';
import { errorResponses } from '../../core/schemas.js';
import { SurveyBody, SurveyResponse } from './survey.schema.js';
import type { SurveyService } from './survey.service.js';

export function createSurveyRoutes(service: SurveyService): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    // A single short-lived, process-wide budget instead of persistent IP or auth buckets.
    let minute = 0;
    let requests = 0;
    app.post('/survey', {
      logLevel: 'silent',
      config: { rateLimit: false },
      bodyLimit: 512,
      schema: {
        tags: ['survey'],
        summary: 'Add a voluntary, self-reported answer to a weekly aggregate.',
        body: SurveyBody,
        response: { 200: SurveyResponse, ...errorResponses },
      },
      onRequest: async (_request, reply) => {
        const current = Math.floor(Date.now() / 60_000);
        if (minute !== current) {
          minute = current;
          requests = 0;
        }
        if (++requests > 60) {
          return reply.code(429).send({ error: 'rate_limited', message: 'Please try later.', statusCode: 429 });
        }
      },
      preValidation: async (request) => {
        // Reject extra fields and non-string values before Ajv strips or coerces them.
        if (!request.headers['content-type']?.match(/^application\/json(?:;|$)/i)
          || !Value.Check(SurveyBody, request.body)) {
          throw badRequest('Invalid survey answers.', 'survey_invalid');
        }
      },
    }, async (request) => service.record(request.body));
  };
}
