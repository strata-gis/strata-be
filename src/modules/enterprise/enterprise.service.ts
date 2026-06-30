import { notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { EnterpriseRepository } from './enterprise.repository.js';

function toOrg(row: { id: string; name: string; policy: unknown }) {
  return { id: row.id, name: row.name, policy: row.policy ?? undefined };
}

export function createEnterpriseService(deps: { repo: EnterpriseRepository }) {
  const { repo } = deps;
  return {
    async create(userId: string, input: { name: string; policy?: Record<string, unknown> }) {
      return toOrg(await repo.createOrganization({ userId, name: input.name, policy: toJsonValue(input.policy ?? {}) }));
    },

    async list(userId: string) {
      return { items: (await repo.listOrganizations(userId)).map(toOrg) };
    },

    async updatePolicy(userId: string, id: string, policy: Record<string, unknown>) {
      const org = await repo.findAdminOrganization(id, userId);
      if (!org) throw notFound('Organization not found', 'organization_not_found');
      return toOrg(await repo.updatePolicy(id, toJsonValue(policy)));
    },
  };
}

export type EnterpriseService = ReturnType<typeof createEnterpriseService>;
