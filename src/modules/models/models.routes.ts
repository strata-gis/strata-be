import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { ModelsService } from './models.service.js';
import {
  ModelPreferenceEntry,
  ModelPreferencesResponse,
  ModelsResponse,
  SetModelPreferenceBody,
  SetModelPreferenceParams,
} from './models.schema.js';

export function createModelsRoutes(deps: { modelsService: ModelsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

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

    app.get(
      '/models/preferences',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['models'],
          summary: 'List the authenticated account model enable/disable preferences',
          security: [{ bearerAuth: [] }],
          response: { 200: ModelPreferencesResponse, ...errorResponses },
        },
      },
      async (request) => deps.modelsService.getPreferences(request.user.id),
    );

    app.put(
      '/models/preferences/:modelId',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['models'],
          summary: 'Enable or disable a managed model for the authenticated account',
          security: [{ bearerAuth: [] }],
          params: SetModelPreferenceParams,
          body: SetModelPreferenceBody,
          response: { 200: ModelPreferenceEntry, ...errorResponses },
        },
      },
      async (request) =>
        deps.modelsService.setPreference(request.user.id, request.params.modelId, request.body.enabled),
    );
  };
}
