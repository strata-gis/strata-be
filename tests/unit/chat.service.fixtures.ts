import { vi } from 'vitest';
import { createChatService } from '../../src/modules/chat/chat.service.js';
import type { ChatMessageRow, ChatRepository } from '../../src/modules/chat/chat.repository.js';
import type { WorkspaceAuthorizer } from '../../src/modules/workspaces/workspaces.authorizer.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

export const proUser: UserContext = {
  id: 'user-1',
  email: 'pro@example.com',
  tier: 'PRO',
  status: 'ACTIVE',
  role: 'USER',
};

export const freeUser: UserContext = {
  ...proUser,
  email: 'free@example.com',
  tier: 'FREE',
};

export const inboxSession = {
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

export function createRepo(overrides: Partial<ChatRepository> = {}): ChatRepository {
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
    appendMessages: vi.fn().mockResolvedValue(undefined),
    findMessageByExternalId: vi.fn().mockResolvedValue(null),
    findMessagesByExternalIds: vi.fn().mockResolvedValue([]),
    listMessages: vi.fn().mockResolvedValue([]),
    countMessages: vi.fn().mockResolvedValue(0),
    syncMessageCount: vi.fn().mockResolvedValue(session),
    findSessionById: vi.fn().mockResolvedValue(null),
    findAccessibleSession: vi.fn().mockResolvedValue(null),
    listAccessibleSessions: vi.fn().mockResolvedValue([]),
    listStaffSessions: vi.fn().mockResolvedValue([]),
    deleteSessionsOlderThan: vi.fn().mockResolvedValue({ count: 0 }),
    ...overrides,
  };
}

// A P2002 as the pg driver adapter reports it, with Postgres' column quoting.
export function uniqueViolation(fields: string[]) {
  return Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
    meta: {
      modelName: 'ChatMessage',
      driverAdapterError: { cause: { originalCode: '23505', kind: 'UniqueConstraintViolation', constraint: { fields } } },
    },
  });
}

// Rows the service asked the repository to append, numbered from nextSequence.
export function appendedRows(repo: ChatRepository, nextSequence = 0): ChatMessageRow[] {
  const [, buildRows] = vi.mocked(repo.appendMessages).mock.calls[0];
  return buildRows(nextSequence);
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

export function createService(repo: ChatRepository = createRepo(), upsertInbox = vi.fn().mockResolvedValue({ id: 'inbox-ws' })) {
  return createChatService({ repo, authorize: createAuthorize(), upsertInbox });
}
