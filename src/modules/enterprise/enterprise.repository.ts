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

    findUserByEmail(email: string) {
      return prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
    },

    countMembers(organizationId: string) {
      return prisma.membership.count({ where: { organizationId } });
    },

    upsertMembership(input: { organizationId: string; userId: string; role: string }) {
      return prisma.membership.upsert({
        where: { organizationId_userId: { organizationId: input.organizationId, userId: input.userId } },
        create: input,
        update: { role: input.role },
      });
    },

    listMembers(organizationId: string) {
      return prisma.membership.findMany({
        where: { organizationId },
        include: { user: { select: { email: true } } },
        orderBy: { createdAt: 'asc' },
      });
    },

    removeMembership(organizationId: string, memberId: string) {
      return prisma.membership.deleteMany({ where: { organizationId, id: memberId } });
    },

    async auditEventsForOrganization(organizationId: string) {
      const members = await prisma.membership.findMany({ where: { organizationId }, select: { userId: true } });
      return prisma.auditEvent.findMany({
        where: { userId: { in: members.map((member) => member.userId) } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    },
  };
}

export type EnterpriseRepository = ReturnType<typeof createEnterpriseRepository>;
