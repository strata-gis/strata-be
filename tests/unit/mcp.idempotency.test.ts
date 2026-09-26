import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createMcpIdempotency, type McpCallResult } from '../../src/modules/mcp/mcp.idempotency.js';
import { createMcpService } from '../../src/modules/mcp/mcp.service.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

interface Receipt {
  userId: string;
  idempotencyKey: string;
  toolName: string;
  status: 'PENDING' | 'SUCCEEDED';
  response: unknown;
  expiresAt: Date;
}

/** Receipts kept in memory, with the unique (user, key) constraint of the real table. */
function receiptRepo() {
  const rows = new Map<string, Receipt>();
  const id = (userId: string, key: string) => `${userId}:${key}`;
  return {
    rows,
    claimReceipt: vi.fn(async (data: { userId: string; idempotencyKey: string; toolName: string; expiresAt: Date }) => {
      if (rows.has(id(data.userId, data.idempotencyKey))) return false;
      rows.set(id(data.userId, data.idempotencyKey), { ...data, status: 'PENDING', response: null });
      return true;
    }),
    findReceipt: vi.fn(async (userId: string, key: string) => rows.get(id(userId, key)) ?? null),
    completeReceipt: vi.fn(async (userId: string, key: string, response: unknown) => {
      const row = rows.get(id(userId, key))!;
      row.status = 'SUCCEEDED';
      row.response = response;
      return row;
    }),
    releaseReceipt: vi.fn(async (userId: string, key: string) => {
      const pending = rows.get(id(userId, key))?.status === 'PENDING';
      if (pending) rows.delete(id(userId, key));
      return { count: pending ? 1 : 0 };
    }),
    deleteExpiredReceipts: vi.fn(async (now: Date) => {
      let count = 0;
      for (const [key, row] of rows) {
        if (row.expiresAt < now) {
          rows.delete(key);
          count += 1;
        }
      }
      return { count };
    }),
  };
}

const result: McpCallResult = { tool: 'mcp__notes__create', output: 'created', creditsCharged: 1 };

describe('MCP idempotency', () => {
  it('runs a keyed call once and replays its outcome to a retry', async () => {
    const repo = receiptRepo();
    const idempotency = createMcpIdempotency({ repo: repo as never, now: () => 1_000 });
    const execute = vi.fn(async () => result);

    const first = await idempotency.run('user_1', 'strata-call_1-abc', 'mcp__notes__create', execute);
    // The client timed out and sends the same key again: nothing runs twice, nothing is charged twice.
    const retry = await idempotency.run('user_1', 'strata-call_1-abc', 'mcp__notes__create', execute);

    expect(first).toEqual(result);
    expect(retry).toEqual({ ...result, creditsCharged: 0, replayed: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a retry while the first call is still running', async () => {
    const repo = receiptRepo();
    const idempotency = createMcpIdempotency({ repo: repo as never, now: () => 1_000 });
    let finish: (value: McpCallResult) => void = () => undefined;
    const slow = idempotency.run('user_1', 'strata-call_2-abc', 'mcp__notes__create', () => new Promise((resolve) => { finish = resolve; }));

    const error = await idempotency.run('user_1', 'strata-call_2-abc', 'mcp__notes__create', async () => result).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('mcp_call_in_progress');
    finish(result);
    await expect(slow).resolves.toEqual(result);
  });

  it('lets a failed call run again under the same key', async () => {
    const repo = receiptRepo();
    const idempotency = createMcpIdempotency({ repo: repo as never, now: () => 1_000 });
    await expect(idempotency.run('user_1', 'strata-call_3-abc', 'mcp__notes__create', async () => {
      throw new Error('upstream down');
    })).rejects.toThrow('upstream down');
    await expect(idempotency.run('user_1', 'strata-call_3-abc', 'mcp__notes__create', async () => result)).resolves.toEqual(result);
  });

  it('rejects a key reused for another tool, and keys of other users do not collide', async () => {
    const repo = receiptRepo();
    const idempotency = createMcpIdempotency({ repo: repo as never, now: () => 1_000 });
    await idempotency.run('user_1', 'strata-call_4-abc', 'mcp__notes__create', async () => result);
    const error = await idempotency.run('user_1', 'strata-call_4-abc', 'mcp__notes__delete', async () => result).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('idempotency_key_reused');
    const execute = vi.fn(async () => result);
    await idempotency.run('user_2', 'strata-call_4-abc', 'mcp__notes__create', execute);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('runs every call without a key and forgets receipts once they expire', async () => {
    const repo = receiptRepo();
    let now = 1_000;
    const idempotency = createMcpIdempotency({ repo: repo as never, now: () => now });
    const execute = vi.fn(async () => result);
    await idempotency.run('user_1', undefined, 'mcp__notes__create', execute);
    await idempotency.run('user_1', undefined, 'mcp__notes__create', execute);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(repo.claimReceipt).not.toHaveBeenCalled();

    await idempotency.run('user_1', 'strata-call_5-abc', 'mcp__notes__create', execute);
    now += 25 * 60 * 60_000;
    await idempotency.run('user_1', 'strata-call_5-abc', 'mcp__notes__create', execute);
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('keeps the gateway from running a mutating MCP tool twice for the same key', async () => {
    const server = {
      id: 'srv_notes', slug: 'notes', name: 'Notes', description: 'Notes', url: 'builtin:notes',
      transport: 'builtin' as const, versionPin: '1.0.0', mutating: true, enabled: true, scanStatus: 'passed' as const,
    };
    const callTool = vi.fn(async () => ({ id: 'note_1' }));
    const credits = {
      resolveAccountId: vi.fn(async () => 'acc_1'),
      hold: vi.fn(async () => 'hold_1'),
      settle: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const service = createMcpService({
      repo: {
        ...receiptRepo(),
        findBySlug: vi.fn(async () => server),
        listUserToggles: vi.fn(async () => []),
        setScanStatus: vi.fn(),
      } as never,
      creditsService: credits as never,
      eventsService: { ingest: vi.fn(async () => ({ accepted: 1 })) } as never,
      pricingRepo: { findToolPrice: vi.fn(async () => ({ credits: 2 })) },
      executors: {
        notes: {
          listTools: async () => [{ name: 'create', description: 'Create a note', inputSchema: {} }],
          callTool,
        },
      },
    });
    const user = { id: 'user_1', email: 'user@example.com', tier: 'PRO', status: 'ACTIVE', role: 'USER' } as UserContext;
    const input = { name: 'mcp__notes__create', arguments: { title: 'Survey' }, idempotencyKey: 'strata-call_9-abc' };

    const first = await service.call(user, input);
    const retry = await service.call(user, input);

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(credits.hold).toHaveBeenCalledTimes(1);
    expect(first.creditsCharged).toBe(2);
    expect(retry).toMatchObject({ output: first.output, creditsCharged: 0, replayed: true });
  });
});
