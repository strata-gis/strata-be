import { badRequest, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import { hasForbiddenContent } from '../../core/privacy.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspacesRepository } from './workspaces.repository.js';
import type { WorkspaceAuthorizer, WorkspaceRole } from './workspaces.authorizer.js';

interface WorkspaceView {
  id: string;
  fingerprint: string;
  name: string;
  settings?: unknown;
  role: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

function toWorkspace(row: {
  id: string;
  ownerId: string;
  fingerprint: string;
  name: string;
  settings: unknown;
  createdAt: Date;
  updatedAt: Date;
  members?: Array<{ role: string }>;
}, userId: string): WorkspaceView {
  const membershipRole = row.members?.[0]?.role;
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    name: row.name,
    settings: row.settings ?? undefined,
    role: row.ownerId === userId ? 'owner' : membershipRole === 'viewer' ? 'viewer' : 'member',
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

const SESSION_FORBIDDEN_EXTRA_KEYS = ['geometry', 'coordinates'] as const;

function hasForbiddenSessionContent(value: unknown): boolean {
  return hasForbiddenContent(value, SESSION_FORBIDDEN_EXTRA_KEYS);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function createWorkspacesService(deps: {
  repo: WorkspacesRepository;
  authorize: WorkspaceAuthorizer;
  requestDeletion: (input: { workspaceId: string; requesterId: string; requesterEmail: string }) => Promise<{ jobId: string }>;
}) {
  const { repo, authorize } = deps;

  async function requireAccessibleWorkspace(user: UserContext, id: string) {
    return (await authorize(user, id, 'read')).workspace;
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
      const current = (await authorize(user, id, 'manage')).workspace;
      const currentSettings = current.settings && typeof current.settings === 'object' && !Array.isArray(current.settings)
        ? current.settings as Record<string, unknown>
        : {};
      return toWorkspace(
        await repo.updateWorkspace(user.id, id, {
          name: input.name,
          settings: input.settings ? toJsonValue({ ...currentSettings, ...input.settings }) : undefined,
        }),
        user.id,
      );
    },

    async putSessions(user: UserContext, id: string, sessions: Array<Record<string, unknown>>) {
      if (sessions.some(hasForbiddenSessionContent)) {
        throw badRequest('Session sync must be metadata-only', 'session_content_forbidden');
      }
      const workspace = (await authorize(user, id, 'write')).workspace;
      for (const session of sessions) {
        await repo.upsertSession({
          workspaceId: workspace.id,
          externalId: String(session.id),
          title: session.title ? String(session.title) : undefined,
          agent: session.agent ? String(session.agent) : undefined,
          messageCount: typeof session.messageCount === 'number' ? session.messageCount : 0,
          // Content persistence defaults to on; clients must explicitly send `false` to opt out.
          contentOptIn: session.contentOptIn !== false,
        });
      }
      return listSessions(user, id);
    },

    async listMembers(user: UserContext, id: string) {
      const workspace = await requireAccessibleWorkspace(user, id);
      return { items: (await repo.listMembers(workspace.id)).map(toMember) };
    },

    async addMember(user: UserContext, id: string, input: { email: string; role?: string }) {
      const workspace = (await authorize(user, id, 'manage')).workspace;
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
      const workspace = (await authorize(user, id, 'manage')).workspace;
      const deleted = await repo.removeMember(workspace.id, memberId);
      if (deleted.count === 0) {
        throw notFound('Workspace member not found', 'workspace_member_not_found');
      }
      return { success: true };
    },

    async delete(user: UserContext, id: string) {
      const workspace = (await authorize(user, id, 'manage')).workspace;
      const { jobId } = await deps.requestDeletion({
        workspaceId: workspace.id,
        requesterId: user.id,
        requesterEmail: user.email,
      });
      return { status: 'deleting' as const, jobId };
    },

    listSessions,
  };
}

export type WorkspacesService = ReturnType<typeof createWorkspacesService>;
