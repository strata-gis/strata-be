import { forbidden, notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspacesRepository } from './workspaces.repository.js';

export type WorkspaceRole = 'owner' | 'member' | 'viewer';
export type WorkspaceCapability = 'read' | 'write' | 'manage';

const CAPABILITIES: Record<WorkspaceRole, ReadonlySet<WorkspaceCapability>> = {
  owner: new Set(['read', 'write', 'manage']),
  member: new Set(['read', 'write']),
  viewer: new Set(['read']),
};

function normalizeRole(role: string | undefined): WorkspaceRole {
  return role === 'viewer' ? 'viewer' : 'member';
}

export function createWorkspaceAuthorizer(deps: { repo: WorkspacesRepository }) {
  return async (user: Pick<UserContext, 'id' | 'email'>, workspaceId: string, capability: WorkspaceCapability = 'read') => {
    const workspace = await deps.repo.findAccessibleWorkspace(user.id, user.email, workspaceId);
    if (!workspace) throw notFound('Workspace not found', 'workspace_not_found');
    const role: WorkspaceRole = workspace.ownerId === user.id ? 'owner' : normalizeRole(workspace.members[0]?.role);
    if (!CAPABILITIES[role].has(capability)) {
      throw forbidden('Workspace role does not allow this operation', 'workspace_permission_denied');
    }
    return { workspace, role };
  };
}

export type WorkspaceAuthorizer = ReturnType<typeof createWorkspaceAuthorizer>;
