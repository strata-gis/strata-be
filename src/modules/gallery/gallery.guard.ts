import type { preHandlerAsyncHookHandler } from 'fastify';
import { forbidden } from '../../core/errors.js';

export function createRequireStaff(): preHandlerAsyncHookHandler {
  return async (request): Promise<void> => {
    if (request.user.role !== 'STAFF' && request.user.role !== 'ADMIN') {
      throw forbidden('Staff role is required to curate the public gallery', 'staff_role_required');
    }
  };
}
