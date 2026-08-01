import { describe, expect, it, vi } from 'vitest';
import { createChatService } from '../../src/modules/chat/chat.service.js';
import type { ChatRepository } from '../../src/modules/chat/chat.repository.js';
import type { WorkspaceAuthorizer } from '../../src/modules/workspaces/workspaces.authorizer.js';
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
    upsertMessagesAtomic: vi.fn().mockResolvedValue(undefined),
    findMessageByExternalId: vi.fn().mockResolvedValue(null),
    findMessagesByExternalIds: vi.fn().mockResolvedValue([]),
    listMessages: vi.fn().mockResolvedValue([]),
    countMessages: vi.fn().mockResolvedValue(0),
    maxSequence: vi.fn().mockResolvedValue({ _max: { sequence: null } }),
    syncMessageCount: vi.fn().mockResolvedValue(session),
    ...overrides,
  };
}

function createAuthorize(): WorkspaceAuthorizer {
  return vi.fn().mockResolvedValue({
    role: 'owner',
    workspace: {
      id: 'ws-internal',
      ownerId: 'user-1',
      fingerprint: 'fp',
      name: 'Project',
      settings: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      members: [],
      deletionRequestedAt: null,
    },
  });
}

describe('chat.service', () => {
  it('rejects message sync for FREE tier', async () => {
    const service = createChatService({ repo: createRepo(), authorize: createAuthorize() });
    await expect(
      service.putMessages(freeUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_sync_forbidden', statusCode: 403 });
  });

  it('rejects content without contentOptIn', async () => {
    const service = createChatService({ repo: createRepo(), authorize: createAuthorize() });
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
    const service = createChatService({ repo, authorize: createAuthorize() });
    const result = await service.putMessages(proUser, 'ws-internal', 'chat-1', [
      { id: 'm1', sequence: 0, role: 'user', source: 'client' },
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'm1', role: 'user' });
    expect(repo.upsertMessagesAtomic).toHaveBeenCalledTimes(1);
  });

  it('whitelists toolCalls fields before persisting', async () => {
    const repo = createRepo();
    const service = createChatService({ repo, authorize: createAuthorize() });
    await service.putMessages(proUser, 'ws-internal', 'chat-1', [
      {
        id: 'm1',
        sequence: 0,
        role: 'assistant',
        source: 'client',
        toolCalls: [{ name: 'web_search', isMutating: false, smuggled: 'dump' } as never],
      },
    ]);
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows[0].toolCalls).toEqual([{ name: 'web_search', isMutating: false }]);
  });

  it('writes nothing when any message in the batch is invalid', async () => {
    const repo = createRepo();
    const service = createChatService({ repo, authorize: createAuthorize() });
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
        { id: 'm2', sequence: 1, role: 'user', source: 'client', content: 'hidden prompt' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_content_forbidden' });
    expect(repo.upsertMessagesAtomic).not.toHaveBeenCalled();
    expect(repo.upsertMessage).not.toHaveBeenCalled();
  });

  it('rejects conflicting sequences for an already stored message id', async () => {
    const repo = createRepo({
      findMessagesByExternalIds: vi.fn().mockResolvedValue([
        { externalId: 'm1', sequence: 7 },
      ]),
    });
    const service = createChatService({ repo, authorize: createAuthorize() });
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_message_conflict', statusCode: 409 });
    expect(repo.upsertMessagesAtomic).not.toHaveBeenCalled();
  });
});
