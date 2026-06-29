import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';

/**
 * OpenAPI docs. Spec is served at /docs/json (the Strata Desktop client contract) and the UI at
 * /docs. Must be registered before routes so dynamic schema collection sees them.
 */
export async function registerSwagger(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Strata Cloud API',
        description:
          'Managed AI, accounts, billing and cloud services consumed by Strata Desktop.',
        version: '0.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: 'JWT access token or opaque Strata session/API token',
          },
        },
      },
    },
  });

  await app.register(swaggerUi, { routePrefix: '/docs' });
}
