import { badRequest, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { EnterpriseRepository } from './enterprise.repository.js';

function policyObject(policy: unknown): Record<string, unknown> {
  return policy && typeof policy === 'object' && !Array.isArray(policy) ? (policy as Record<string, unknown>) : {};
}

function numericPolicy(policy: Record<string, unknown>, key: string, fallback: number): number {
  return typeof policy[key] === 'number' ? policy[key] : fallback;
}

function toOrg(row: { id: string; name: string; policy: unknown }) {
  const policy = policyObject(row.policy);
  return {
    id: row.id,
    name: row.name,
    policy,
    seatsLimit: numericPolicy(policy, 'seatsLimit', 1),
    pooledCredits: numericPolicy(policy, 'pooledCredits', 0),
    sso: policyObject(policy.sso),
  };
}

function toMember(row: {
  id: string;
  userId: string;
  role: string;
  user: { email: string };
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    userId: row.userId,
    email: row.user.email,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAudit(row: {
  id: string;
  userId: string | null;
  workspaceId: string | null;
  type: string;
  toolName: string | null;
  outcome: string | null;
  metadata: unknown;
  createdAt: Date;
}) {
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    type: row.type,
    toolName: row.toolName,
    outcome: row.outcome,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export function createEnterpriseService(deps: { repo: EnterpriseRepository }) {
  const { repo } = deps;

  async function requireAdminOrg(userId: string, id: string) {
    const org = await repo.findAdminOrganization(id, userId);
    if (!org) throw notFound('Organization not found', 'organization_not_found');
    return org;
  }

  async function patchPolicy(userId: string, id: string, patch: Record<string, unknown>) {
    const org = await requireAdminOrg(userId, id);
    return toOrg(await repo.updatePolicy(id, toJsonValue({ ...policyObject(org.policy), ...patch })));
  }

  return {
    async create(userId: string, input: { name: string; policy?: Record<string, unknown> }) {
      return toOrg(
        await repo.createOrganization({
          userId,
          name: input.name,
          policy: toJsonValue({ seatsLimit: 1, pooledCredits: 0, ...(input.policy ?? {}) }),
        }),
      );
    },

    async list(userId: string) {
      return { items: (await repo.listOrganizations(userId)).map(toOrg) };
    },

    async updatePolicy(userId: string, id: string, policy: Record<string, unknown>) {
      await requireAdminOrg(userId, id);
      return toOrg(await repo.updatePolicy(id, toJsonValue(policy)));
    },

    async listMembers(userId: string, id: string) {
      await requireAdminOrg(userId, id);
      return { items: (await repo.listMembers(id)).map(toMember) };
    },

    async addMember(userId: string, id: string, input: { email: string; role?: string }) {
      const org = await requireAdminOrg(userId, id);
      const email = input.email.trim().toLowerCase();
      const user = await repo.findUserByEmail(email);
      if (!user) throw notFound('User not found', 'user_not_found');
      const members = await repo.listMembers(id);
      const alreadyMember = members.some((member) => member.userId === user.id);
      const seatsLimit = numericPolicy(policyObject(org.policy), 'seatsLimit', 1);
      if (!alreadyMember && members.length >= seatsLimit) {
        throw badRequest('Organization seat limit exceeded', 'seat_limit_exceeded');
      }
      await repo.upsertMembership({ organizationId: id, userId: user.id, role: input.role ?? 'member' });
      return { items: (await repo.listMembers(id)).map(toMember) };
    },

    async removeMember(userId: string, id: string, memberId: string) {
      await requireAdminOrg(userId, id);
      const deleted = await repo.removeMembership(id, memberId);
      if (deleted.count === 0) throw notFound('Organization member not found', 'organization_member_not_found');
      return { success: true };
    },

    async updateSeats(userId: string, id: string, seatsLimit: number) {
      if (seatsLimit < 1) throw badRequest('Seats limit must be at least 1', 'invalid_seats_limit');
      return patchPolicy(userId, id, { seatsLimit });
    },

    async updatePooledCredits(userId: string, id: string, pooledCredits: number) {
      if (pooledCredits < 0) throw badRequest('Pooled credits must be non-negative', 'invalid_pooled_credits');
      return patchPolicy(userId, id, { pooledCredits });
    },

    async configureSso(userId: string, id: string, sso: Record<string, unknown>) {
      return patchPolicy(userId, id, { sso });
    },

    async auditExport(userId: string, id: string) {
      await requireAdminOrg(userId, id);
      return { items: (await repo.auditEventsForOrganization(id)).map(toAudit) };
    },
  };
}

export type EnterpriseService = ReturnType<typeof createEnterpriseService>;
