import { describe, expect, it, vi } from 'vitest';
import { createRepo, createService, freeUser, proUser, uniqueViolation } from './chat.service.fixtures.js';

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

  it('maps a new id on an already used sequence to chat_message_conflict', async () => {
    const repo = createRepo({
      upsertMessagesAtomic: vi.fn().mockRejectedValue(uniqueViolation(['"sessionId"', 'sequence'])),
    });
    const service = createService(repo);
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm-new', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toMatchObject({ code: 'chat_message_conflict', statusCode: 409 });
    expect(repo.listMessages).not.toHaveBeenCalled();
  });

  it('leaves unique violations on other columns unmapped', async () => {
    const violation = uniqueViolation(['"sessionId"', '"externalId"']);
    const repo = createRepo({ upsertMessagesAtomic: vi.fn().mockRejectedValue(violation) });
    const service = createService(repo);
    await expect(
      service.putMessages(proUser, 'ws-internal', 'chat-1', [
        { id: 'm1', sequence: 0, role: 'user', source: 'client' },
      ]),
    ).rejects.toBe(violation);
  });
});
