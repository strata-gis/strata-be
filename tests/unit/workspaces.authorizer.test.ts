import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceAuthorizer } from '../../src/modules/workspaces/workspaces.authorizer.js';

const user = { id: 'user-1', email: 'user@example.com' };

function repoFor(role: string, ownerId = 'owner-1') {
  return {
    findAccessibleWorkspace: vi.fn(async () => ({
      id: 'ws-1',
      ownerId,
      members: [{ role }],
      deletionRequestedAt: null,
    })),
  } as never;
}

describe('workspace authorizer', () => {
  it('allows viewers to read but not mutate', async () => {
    const authorize = createWorkspaceAuthorizer({ repo: repoFor('viewer') });
    await expect(authorize(user, 'ws-1', 'read')).resolves.toMatchObject({ role: 'viewer' });
    await expect(authorize(user, 'ws-1', 'write')).rejects.toMatchObject({ statusCode: 403, code: 'workspace_permission_denied' });
  });

  it('allows members to write but reserves management for owners', async () => {
    const authorize = createWorkspaceAuthorizer({ repo: repoFor('member') });
    await expect(authorize(user, 'ws-1', 'write')).resolves.toMatchObject({ role: 'member' });
    await expect(authorize(user, 'ws-1', 'manage')).rejects.toMatchObject({ statusCode: 403 });
    await expect(createWorkspaceAuthorizer({ repo: repoFor('viewer', user.id) })(user, 'ws-1', 'manage'))
      .resolves.toMatchObject({ role: 'owner' });
  });

  it('returns 404 for inaccessible workspaces', async () => {
    const repo = { findAccessibleWorkspace: vi.fn(async () => null) } as never;
    await expect(createWorkspaceAuthorizer({ repo })(user, 'other', 'read'))
      .rejects.toMatchObject({ statusCode: 404, code: 'workspace_not_found' });
  });
});
