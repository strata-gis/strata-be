import { describe, expect, it, vi } from 'vitest';
import { createChatService } from '../../src/modules/chat/chat.service.js';
import type { ChatRepository } from '../../src/modules/chat/chat.repository.js';
import type { WorkspacesRepository } from '../../src/modules/workspaces/workspaces.repository.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const proUser: UserContext = {
  id: 'user-1',
  email: 'pro@example.com',
  tier: 'PRO',
  status: 'ACTIVE',
};

const freeUser: UserContext = {
  ...proUser,
  tier: 'FREE',
};

function createRepo(overrides: Partial<ChatRepository> = {}): ChatRepository {
  const session = {
    id: 'session-internal',
    workspaceId: 'ws-internal',
    externalId: 'chat-1',
    title: 'Planning',
    agent: 'editor',
    messageCount: 0,
    contentOptIn: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  return {
    findSessionByExternalId: vi.fn().mockResolvedValue(session),
    upsertSession: vi.fn().mockResolvedValue(session),
    upsertMessage: vi.fn().mockImplementation(async (input) => ({
      ...input,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    })),
    findMessageByExternalId: vi.fn().mockResolvedValue(null),
    listMessages: vi.fn().mockResolvedValue([]),
    countMessages: vi.fn().mockResolvedValue(0),
    maxSequence: vi.fn().mockResolvedValue({ _max: { sequence: null } }),
    syncMessageCount: vi.fn().mockResolvedValue(session),
    ...overrides,
  };
}

function createWorkspaces(): Pick<WorkspacesRepository, 'findAccessibleWorkspace'> {
  return {
    findAccessibleWorkspace: vi.fn().mockResolvedValue({
      id: 'ws-internal',
      ownerId: 'user-1',
      fingerprint: 'fp',
      name: 'Project',
      settings: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
  };
}

describe('chat.service', () => {
  it('rejects message sync for FREE tier', async () => {
    const service = createChatService({ repo: createRepo(), workspaces: createWorkspaces() });
    await expect(
      service.putMessages(freeUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_sync_forbidden', statusCode: 403 });
  });

  it('rejects content without contentOptIn', async () => {
    const service = createChatService({ repo: createRepo(), workspaces: createWorkspaces() });
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client', content: 'secret prompt' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_content_forbidden', statusCode: 400 });
  });

  it('accepts metadata-only messages for PRO tier', async () => {
    const repo = createRepo({
      listMessages: vi.fn().mockResolvedValue([
        {
          externalId: 'm1',
          sequence: 0,
          role: 'user',
          source: 'client',
          model: null,
          provider: null,
          agentMode: null,
          agentRunId: null,
          requestId: null,
          tokensIn: null,
          tokensOut: null,
          stopReason: null,
          outcome: null,
          errorCode: null,
          latencyMs: null,
          toolCalls: null,
          content: null,
          contentBlocks: null,
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
        },
      ]),
    });
    const service = createChatService({ repo, workspaces: createWorkspaces() });
    const result = await service.putMessages(proUser, 'ws-internal', 'chat-1', [
      { id: 'm1', sequence: 0, role: 'user', source: 'client' },
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'm1', role: 'user' });
    expect(repo.upsertMessage).toHaveBeenCalled();
    expect(repo.syncMessageCount).toHaveBeenCalled();
  });
});
