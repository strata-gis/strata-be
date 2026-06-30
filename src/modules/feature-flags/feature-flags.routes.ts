import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { FeatureFlagsService } from './feature-flags.service.js';
import { FeaturesResponse } from './feature-flags.schema.js';

/**
 * Feature-flags HTTP surface (B1): the client reads `GET /v1/features` to gate UI consistently with
 * the server (allowed models/tools, monthly grant, rate limit) for the authenticated user's tier.
 */
export function createFeatureFlagsRoutes(deps: { featureFlagsService: FeatureFlagsService }): FastifyPluginAsync {
  const { featureFlagsService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get(
      '/features',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['feature-flags'],
          summary: 'Get the tier capabilities for the authenticated user',
          security: [{ bearerAuth: [] }],
          response: { 200: FeaturesResponse, ...errorResponses },
        },
      },
      async (request) => featureFlagsService.getFeatures(request.user.tier),
    );
  };
}
