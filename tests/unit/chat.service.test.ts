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
  role: 'USER',
};

const freeUser: UserContext = {
  ...proUser,
  email: 'free@example.com',
  tier: 'FREE',
};

const inboxSession = {
  id: 'session-internal',
  workspaceId: 'inbox-ws',
  externalId: 'desktop-1',
  title: null as string | null,
  agent: null as string | null,
  messageCount: 0,
  contentOptIn: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

function createRepo(overrides: Partial<ChatRepository> = {}): ChatRepository {
  const session = {
    ...inboxSession,
    workspaceId: 'ws-internal',
    externalId: 'chat-1',
    title: 'Planning',
    agent: 'editor',
    contentOptIn: false,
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
    findSessionById: vi.fn().mockResolvedValue(null),
    findAccessibleSession: vi.fn().mockResolvedValue(null),
    listAccessibleSessions: vi.fn().mockResolvedValue([]),
    listStaffSessions: vi.fn().mockResolvedValue([]),
    deleteSessionsOlderThan: vi.fn().mockResolvedValue({ count: 0 }),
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

function createService(repo: ChatRepository = createRepo(), upsertInbox = vi.fn().mockResolvedValue({ id: 'inbox-ws' })) {
  return createChatService({ repo, authorize: createAuthorize(), upsertInbox });
}

describe('chat.service', () => {
  it('rejects message sync for FREE tier', async () => {
    const service = createService();
    await expect(
      service.putMessages(freeUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_sync_forbidden', statusCode: 403 });
  });

  it('rejects content without contentOptIn', async () => {
    const service = createService();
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
    const service = createService(repo);
    const result = await service.putMessages(proUser, 'ws-internal', 'chat-1', [
      { id: 'm1', sequence: 0, role: 'user', source: 'client' },
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'm1', role: 'user' });
    expect(repo.upsertMessagesAtomic).toHaveBeenCalledTimes(1);
  });

  it('whitelists toolCalls fields before persisting', async () => {
    const repo = createRepo();
    const service = createService(repo);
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
    const service = createService(repo);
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
    const service = createService(repo);
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_message_conflict', statusCode: 409 });
    expect(repo.upsertMessagesAtomic).not.toHaveBeenCalled();
  });

  it('creates a managed inbox and two messages for a FREE gateway turn', async () => {
    const upsertInbox = vi.fn().mockResolvedValue({ id: 'inbox-ws' });
    const repo = createRepo({
      findSessionByExternalId: vi.fn().mockResolvedValue(null),
      upsertSession: vi.fn().mockResolvedValue(inboxSession),
    });
    const service = createChatService({ repo, authorize: createAuthorize(), upsertInbox });
    await service.recordGatewayTurn(freeUser, {
      sessionId: 'desktop-1',
      requestId: 'req-1',
      model: 'google/gemini-3.5-flash',
      provider: 'fake',
      userMessage: { content: 'Where is the park?' },
      completion: { text: 'North of the river.', usage: { input_tokens: 4, output_tokens: 6 } },
    });
    expect(upsertInbox).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: 'user-1',
      fingerprint: 'managed-inbox',
      name: 'Managed chat',
    }));
    expect(repo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'inbox-ws',
      externalId: 'desktop-1',
      title: 'Where is the park?',
      contentOptIn: true,
    }));
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ role: 'user', content: 'Where is the park?' });
    expect(rows[1]).toMatchObject({ role: 'assistant', content: 'North of the river.', outcome: 'ok' });
  });

  it('redacts WKT and omits image data when recording a gateway turn', async () => {
    const repo = createRepo({
      findSessionByExternalId: vi.fn().mockResolvedValue(null),
      upsertSession: vi.fn().mockResolvedValue(inboxSession),
    });
    const service = createService(repo);
    await service.recordGatewayTurn(freeUser, {
      sessionId: 'desktop-2',
      requestId: 'req-2',
      model: 'managed-plan',
      provider: 'fake',
      userMessage: {
        content: 'Clip POLYGON((0 0,1 1,0 1,0 0)) data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      },
      completion: { text: 'done POINT(9 45)', usage: { input_tokens: 1, output_tokens: 1 } },
    });
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows[0].content).toContain('[geometry redacted]');
    expect(rows[0].content).toContain('[image omitted]');
    expect(rows[0].content).not.toContain('POLYGON');
    expect(rows[0].content).not.toContain('base64');
    expect(rows[1].content).toContain('[geometry redacted]');
    expect(rows[1].content).not.toContain('POINT(');
  });

  it('stores the user prompt beside an error turn when content is opted in', async () => {
    const repo = createRepo({
      findSessionByExternalId: vi.fn().mockResolvedValue(null),
      upsertSession: vi.fn().mockResolvedValue(inboxSession),
    });
    const service = createService(repo);
    await service.recordErrorTurn(freeUser, {
      sessionId: 'desktop-err',
      requestId: 'req-err',
      model: 'anthropic/claude-opus-4.7',
      errorCode: 'managed_provider_funding_required',
      userMessage: { content: 'Select the forest polygons' },
    });
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ role: 'user', externalId: 'req-err:user', content: 'Select the forest polygons' });
    expect(rows[1]).toMatchObject({
      role: 'assistant',
      externalId: 'req-err:error',
      outcome: 'error',
      errorCode: 'managed_provider_funding_required',
    });
  });

  it('keeps the user row but omits its text when content is not opted in', async () => {
    const repo = createRepo();
    const service = createService(repo);
    await service.recordErrorTurn(freeUser, {
      sessionId: 'chat-1',
      requestId: 'req-private',
      model: 'anthropic/claude-opus-4.7',
      errorCode: 'managed_provider_busy',
      userMessage: { content: 'private prompt' },
    });
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows[0]).toMatchObject({ role: 'user', content: undefined });
    expect(JSON.stringify(rows)).not.toContain('private prompt');
    expect(rows[1]).toMatchObject({ outcome: 'error', errorCode: 'managed_provider_busy' });
  });

  it('redacts geometry and images on an error turn', async () => {
    const repo = createRepo({
      findSessionByExternalId: vi.fn().mockResolvedValue(null),
      upsertSession: vi.fn().mockResolvedValue(inboxSession),
    });
    const service = createService(repo);
    await service.recordErrorTurn(freeUser, {
      sessionId: 'desktop-redact',
      requestId: 'req-redact',
      model: 'anthropic/claude-opus-4.7',
      errorCode: 'client_disconnected',
      userMessage: {
        content: 'Clip POLYGON((0 0,1 1,0 1,0 0)) data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      },
    });
    const rows = (repo.upsertMessagesAtomic as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(rows[0].content).toContain('[geometry redacted]');
    expect(rows[0].content).toContain('[image omitted]');
    expect(rows[0].content).not.toContain('POLYGON');
    expect(rows[0].content).not.toContain('base64');
  });
});
