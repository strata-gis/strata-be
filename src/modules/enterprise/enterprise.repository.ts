import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createEnterpriseRepository(prisma: Database) {
  return {
    async createOrganization(input: { userId: string; name: string; policy?: Prisma.InputJsonValue }) {
      return prisma.organization.create({
        data: {
          name: input.name,
          policy: input.policy,
          memberships: { create: { userId: input.userId, role: 'admin' } },
        },
      });
    },

    listOrganizations(userId: string) {
      return prisma.organization.findMany({
        where: { memberships: { some: { userId } } },
        orderBy: { createdAt: 'desc' },
      });
    },

    findAdminOrganization(id: string, userId: string) {
      return prisma.organization.findFirst({ where: { id, memberships: { some: { userId, role: 'admin' } } } });
    },

    updatePolicy(id: string, policy: Prisma.InputJsonValue) {
      return prisma.organization.update({ where: { id }, data: { policy } });
    },
  };
}

export type EnterpriseRepository = ReturnType<typeof createEnterpriseRepository>;
