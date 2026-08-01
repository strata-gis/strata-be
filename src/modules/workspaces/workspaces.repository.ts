import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createWorkspacesRepository(prisma: Database) {
  return {
    upsertWorkspace(input: { ownerId: string; fingerprint: string; name: string; settings?: Prisma.InputJsonValue }) {
      return prisma.workspace.upsert({
        where: { ownerId_fingerprint: { ownerId: input.ownerId, fingerprint: input.fingerprint } },
        create: input,
        update: { name: input.name, settings: input.settings },
      });
    },

    listWorkspaces(userId: string, email: string) {
      return prisma.workspace.findMany({
        where: {
          deletionRequestedAt: null,
          OR: [{ ownerId: userId }, { members: { some: { OR: [{ userId }, { email }] } } }],
        },
        include: { members: { where: { OR: [{ userId }, { email }] } } },
        orderBy: { updatedAt: 'desc' },
      });
    },

    findOwnedWorkspace(ownerId: string, id: string) {
      return prisma.workspace.findFirst({ where: { id, ownerId } });
    },

    findAccessibleWorkspace(userId: string, email: string, id: string) {
      return prisma.workspace.findFirst({
        where: {
          id,
          deletionRequestedAt: null,
          OR: [{ ownerId: userId }, { members: { some: { OR: [{ userId }, { email }] } } }],
        },
        include: { members: { where: { OR: [{ userId }, { email }] } } },
      });
    },

    updateWorkspace(ownerId: string, id: string, data: { name?: string; settings?: Prisma.InputJsonValue }) {
      return prisma.workspace.update({ where: { id, ownerId }, data });
    },

    findUserByEmail(email: string) {
      return prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
    },

    async upsertMember(input: { workspaceId: string; email: string; userId?: string | null; role: string }) {
      const data = { email: input.email, userId: input.userId ?? null, role: input.role };
      return prisma.workspaceMember.upsert({
        where: { workspaceId_email: { workspaceId: input.workspaceId, email: input.email } },
        create: { workspaceId: input.workspaceId, ...data },
        update: data,
      });
    },

    listMembers(workspaceId: string) {
      return prisma.workspaceMember.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });
    },

    removeMember(workspaceId: string, memberId: string) {
      return prisma.workspaceMember.deleteMany({ where: { workspaceId, id: memberId } });
    },

    markDeletionRequested(id: string) {
      return prisma.workspace.update({ where: { id }, data: { deletionRequestedAt: new Date() } });
    },

    upsertSession(input: {
      workspaceId: string;
      externalId: string;
      title?: string;
      agent?: string;
      messageCount?: number;
      contentOptIn?: boolean;
    }) {
      const { workspaceId, externalId, ...data } = input;
      return prisma.chatSession.upsert({
        where: { workspaceId_externalId: { workspaceId, externalId } },
        create: { workspaceId, externalId, ...data },
        update: data,
      });
    },

    listSessions(workspaceId: string) {
      return prisma.chatSession.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' } });
    },
  };
}

export type WorkspacesRepository = ReturnType<typeof createWorkspacesRepository>;
