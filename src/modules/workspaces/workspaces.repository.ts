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

    listWorkspaces(ownerId: string) {
      return prisma.workspace.findMany({ where: { ownerId }, orderBy: { updatedAt: 'desc' } });
    },

    findOwnedWorkspace(ownerId: string, id: string) {
      return prisma.workspace.findFirst({ where: { id, ownerId } });
    },

    updateWorkspace(ownerId: string, id: string, data: { name?: string; settings?: Prisma.InputJsonValue }) {
      return prisma.workspace.update({ where: { id, ownerId }, data });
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
