import { notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { WorkspacesRepository } from './workspaces.repository.js';

function toWorkspace(row: {
  id: string;
  fingerprint: string;
  name: string;
  settings: unknown;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    name: row.name,
    settings: row.settings ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createWorkspacesService(deps: { repo: WorkspacesRepository }) {
  const { repo } = deps;

  async function requireWorkspace(userId: string, id: string) {
    const workspace = await repo.findOwnedWorkspace(userId, id);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    return workspace;
  }

  async function listSessions(userId: string, id: string) {
    const workspace = await requireWorkspace(userId, id);
    return {
      items: (await repo.listSessions(workspace.id)).map((session) => ({
        id: session.externalId,
        title: session.title ?? undefined,
        agent: session.agent ?? undefined,
        messageCount: session.messageCount,
        contentOptIn: session.contentOptIn,
      })),
    };
  }

  return {
    async upsert(userId: string, input: { fingerprint: string; name: string; settings?: Record<string, unknown> }) {
      return toWorkspace(
        await repo.upsertWorkspace({
          ownerId: userId,
          fingerprint: input.fingerprint,
          name: input.name,
          settings: toJsonValue(input.settings ?? {}),
        }),
      );
    },

    async list(userId: string) {
      return { items: (await repo.listWorkspaces(userId)).map(toWorkspace) };
    },

    async get(userId: string, id: string) {
      return toWorkspace(await requireWorkspace(userId, id));
    },

    async patch(userId: string, id: string, input: { name?: string; settings?: Record<string, unknown> }) {
      await requireWorkspace(userId, id);
      return toWorkspace(
        await repo.updateWorkspace(userId, id, {
          name: input.name,
          settings: input.settings ? toJsonValue(input.settings) : undefined,
        }),
      );
    },

    async putSessions(userId: string, id: string, sessions: Array<Record<string, unknown>>) {
      const workspace = await requireWorkspace(userId, id);
      for (const session of sessions) {
        await repo.upsertSession({
          workspaceId: workspace.id,
          externalId: String(session.id),
          title: session.title ? String(session.title) : undefined,
          agent: session.agent ? String(session.agent) : undefined,
          messageCount: typeof session.messageCount === 'number' ? session.messageCount : 0,
          contentOptIn: session.contentOptIn === true,
        });
      }
      return listSessions(userId, id);
    },

    listSessions,
  };
}

export type WorkspacesService = ReturnType<typeof createWorkspacesService>;
