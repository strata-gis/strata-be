import { badRequest, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspacesRepository } from './workspaces.repository.js';

function toWorkspace(row: {
  id: string;
  ownerId: string;
  fingerprint: string;
  name: string;
  settings: unknown;
  createdAt: Date;
  updatedAt: Date;
}, userId: string) {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    name: row.name,
    settings: row.settings ?? undefined,
    role: row.ownerId === userId ? ('owner' as const) : ('member' as const),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMember(row: {
  id: string;
  userId: string | null;
  email: string | null;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    userId: row.userId,
    email: row.email,
    role: row.role === 'viewer' ? ('viewer' as const) : ('member' as const),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const FORBIDDEN_SESSION_KEYS = new Set(['prompt', 'response', 'messages', 'content', 'geometry', 'coordinates']);

function hasForbiddenSessionContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenSessionContent);
  return Object.entries(value).some(([key, child]) => FORBIDDEN_SESSION_KEYS.has(key) || hasForbiddenSessionContent(child));
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function createWorkspacesService(deps: { repo: WorkspacesRepository }) {
  const { repo } = deps;

  async function requireOwnedWorkspace(user: UserContext, id: string) {
    const workspace = await repo.findOwnedWorkspace(user.id, id);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    return workspace;
  }

  async function requireAccessibleWorkspace(user: UserContext, id: string) {
    const workspace = await repo.findAccessibleWorkspace(user.id, user.email, id);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    return workspace;
  }

  async function listSessions(user: UserContext, id: string) {
    const workspace = await requireAccessibleWorkspace(user, id);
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
    async upsert(user: UserContext, input: { fingerprint: string; name: string; settings?: Record<string, unknown> }) {
      return toWorkspace(
        await repo.upsertWorkspace({
          ownerId: user.id,
          fingerprint: input.fingerprint,
          name: input.name,
          settings: toJsonValue(input.settings ?? {}),
        }),
        user.id,
      );
    },

    async list(user: UserContext) {
      return { items: (await repo.listWorkspaces(user.id, user.email)).map((row) => toWorkspace(row, user.id)) };
    },

    async get(user: UserContext, id: string) {
      return toWorkspace(await requireAccessibleWorkspace(user, id), user.id);
    },

    async patch(user: UserContext, id: string, input: { name?: string; settings?: Record<string, unknown> }) {
      await requireOwnedWorkspace(user, id);
      return toWorkspace(
        await repo.updateWorkspace(user.id, id, {
          name: input.name,
          settings: input.settings ? toJsonValue(input.settings) : undefined,
        }),
        user.id,
      );
    },

    async putSessions(user: UserContext, id: string, sessions: Array<Record<string, unknown>>) {
      if (sessions.some(hasForbiddenSessionContent)) {
        throw badRequest('Session sync must be metadata-only', 'session_content_forbidden');
      }
      const workspace = await requireAccessibleWorkspace(user, id);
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
      return listSessions(user, id);
    },

    async listMembers(user: UserContext, id: string) {
      const workspace = await requireAccessibleWorkspace(user, id);
      return { items: (await repo.listMembers(workspace.id)).map(toMember) };
    },

    async addMember(user: UserContext, id: string, input: { email: string; role?: string }) {
      const workspace = await requireOwnedWorkspace(user, id);
      const email = normalizeEmail(input.email);
      if (email === user.email) {
        throw badRequest('Owner is already a workspace member', 'workspace_member_self');
      }
      const linkedUser = await repo.findUserByEmail(email);
      await repo.upsertMember({
        workspaceId: workspace.id,
        email,
        userId: linkedUser?.id ?? null,
        role: input.role ?? 'member',
      });
      return { items: (await repo.listMembers(workspace.id)).map(toMember) };
    },

    async removeMember(user: UserContext, id: string, memberId: string) {
      const workspace = await requireOwnedWorkspace(user, id);
      const deleted = await repo.removeMember(workspace.id, memberId);
      if (deleted.count === 0) {
        throw notFound('Workspace member not found', 'workspace_member_not_found');
      }
      return { success: true };
    },

    listSessions,
  };
}

export type WorkspacesService = ReturnType<typeof createWorkspacesService>;
