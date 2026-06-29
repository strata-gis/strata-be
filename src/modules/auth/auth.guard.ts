import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { unauthorized } from '../../core/errors.js';
import type { AuthService } from './auth.service.js';
import type { AccessTokenPayload, UserContext } from './auth.types.js';

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: preHandlerAsyncHookHandler;
  }
  interface FastifyRequest {
    user: UserContext;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AccessTokenPayload;
    user: UserContext;
  }
}

function extractBearer(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw unauthorized('Missing bearer token', 'missing_token');
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    throw unauthorized('Missing bearer token', 'missing_token');
  }
  return token;
}

/**
 * Dual-mode authentication: try the JWT access token first, then fall back to an opaque
 * API/session token (the value the Strata Desktop stores via setPlanSessionToken()).
 * Populates request.user with a fresh UserContext from the database.
 */
export function createAuthGuard(authService: AuthService): preHandlerAsyncHookHandler {
  return async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const token = extractBearer(request);

    let payload: AccessTokenPayload | null = null;
    try {
      payload = await request.jwtVerify<AccessTokenPayload>();
    } catch {
      payload = null;
    }

    if (payload) {
      const ctx = await authService.getUserContext(payload.sub);
      if (!ctx) {
        throw unauthorized('User no longer exists', 'invalid_token');
      }
      request.user = ctx;
      return;
    }

    const ctx = await authService.authenticateApiToken(token);
    if (!ctx) {
      throw unauthorized('Invalid or expired token', 'invalid_token');
    }
    request.user = ctx;
  };
}
