import 'fastify';

declare module 'fastify' {
  interface FastifyContextConfig {
    rateLimit?: false | { max?: number; timeWindow?: string | number };
  }
}

export {};
