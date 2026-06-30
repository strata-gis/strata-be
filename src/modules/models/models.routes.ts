import type { FastifyPluginAsync } from 'fastify';
import { errorResponses } from '../../core/schemas.js';
import type { ModelsService } from './models.service.js';
import { ModelsResponse } from './models.schema.js';

export function createModelsRoutes(deps: { modelsService: ModelsService }): FastifyPluginAsync {
  return async (app) => {
    app.get(
      '/models',
      {
        schema: {
          tags: ['models'],
          summary: 'List managed model catalog',
          response: { 200: ModelsResponse, ...errorResponses },
        },
      },
      async () => deps.modelsService.listModels(),
    );
  };
}
