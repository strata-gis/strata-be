import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../../src/core/prisma.js';
import { createChatRepository, type ChatMessageRow } from '../../src/modules/chat/chat.repository.js';

// Records the order of statements issued inside the transaction.
function createPrismaMock(lastSequence: number | null) {
  const statements: string[] = [];
  const tx = {
    chatSession: {
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        statements.push(`session.update(${Object.keys(args.data).join(',')})`);
      }),
    },
    chatMessage: {
      aggregate: vi.fn(async () => {
        statements.push('message.aggregate');
        return { _max: { sequence: lastSequence } };
      }),
      upsert: vi.fn(async (args: { create: { sequence: number } }) => {
        statements.push(`message.upsert(${args.create.sequence})`);
      }),
      count: vi.fn(async () => {
        statements.push('message.count');
        return 2;
      }),
    },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) };
  return { repo: createChatRepository(prisma as unknown as Database), statements };
}

function row(sequence: number): ChatMessageRow {
  return { sessionId: 'session-1', externalId: `m${sequence}`, sequence, role: 'user', source: 'gateway' };
}

describe('chat.repository', () => {
  it('locks the session before reading the last sequence it appends after', async () => {
    const { repo, statements } = createPrismaMock(3);
    await repo.appendMessages('session-1', (next) => [row(next), row(next + 1)]);
    expect(statements).toEqual([
      'session.update(updatedAt)',
      'message.aggregate',
      'message.upsert(4)',
      'message.upsert(5)',
      'message.count',
      'session.update(messageCount)',
    ]);
  });

  it('starts an empty session at sequence 0', async () => {
    const { repo } = createPrismaMock(null);
    const buildRows = vi.fn((next: number) => [row(next)]);
    await repo.appendMessages('session-1', buildRows);
    expect(buildRows).toHaveBeenCalledWith(0);
  });

  it('serializes client sync batches on the same session lock', async () => {
    const { repo, statements } = createPrismaMock(9);
    await repo.upsertMessagesAtomic('session-1', [row(0)]);
    expect(statements).toEqual([
      'session.update(updatedAt)',
      'message.upsert(0)',
      'message.count',
      'session.update(messageCount)',
    ]);
  });
});
