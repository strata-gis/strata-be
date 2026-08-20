import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;
let freeToken = '';
let proToken = '';
let workspaceId = '';

async function register(email: string): Promise<{ token: string; userId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email, password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  const user = await prisma.user.findUnique({ where: { email } });
  return { token: res.json().accessToken as string, userId: user!.id };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');

  const free = await register('chat-free@example.com');
  freeToken = free.token;

  const pro = await register('chat-pro@example.com');
  proToken = pro.token;
  await prisma.account.update({ where: { userId: pro.userId }, data: { tier: 'PRO' } });

  const workspace = await app.inject({
    method: 'POST',
    url: '/v1/workspaces',
    headers: auth(proToken),
    payload: { fingerprint: 'chat-project', name: 'Chat project' },
  });
  workspaceId = workspace.json().id as string;

  await app.inject({
    method: 'PUT',
    url: `/v1/workspaces/${workspaceId}/sessions`,
    headers: auth(proToken),
    payload: {
      sessions: [{ id: 'session-1', title: 'Layer review', agent: 'editor', messageCount: 0, contentOptIn: false }],
    },
  });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('chat message sync', () => {
  it('rejects FREE tier with chat_sync_forbidden', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(freeToken),
      payload: {
        messages: [{ id: 'm1', sequence: 0, role: 'user', source: 'client' }],
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'chat_sync_forbidden' });
  });

  it('upserts metadata-only messages and lists them in sequence order', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(proToken),
      payload: {
        messages: [
          { id: 'm1', sequence: 0, role: 'user', source: 'client', requestId: 'req-1' },
          { id: 'm2', sequence: 1, role: 'assistant', source: 'client', model: 'managed-plan', tokensOut: 12 },
        ],
      },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().items).toHaveLength(2);

    const list = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(proToken),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((item: { id: string }) => item.id)).toEqual(['m1', 'm2']);

    const session = await prisma.chatSession.findFirst({
      where: { workspaceId, externalId: 'session-1' },
      include: { messages: true },
    });
    expect(session?.messageCount).toBe(2);
    expect(session?.messages.every((message) => message.content === null)).toBe(true);
  });

  it('rejects content without contentOptIn', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(proToken),
      payload: {
        messages: [{ id: 'm3', sequence: 2, role: 'user', source: 'client', content: 'hidden prompt' }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'chat_content_forbidden' });
  });

  it('strips unknown toolCalls keys so content cannot bypass the opt-in gate', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(proToken),
      payload: {
        messages: [{
          id: 'm4',
          sequence: 3,
          role: 'assistant',
          source: 'client',
          toolCalls: [{ name: 'web_search', isMutating: false, smuggled: 'full conversation dump' }],
        }],
      },
    });
    expect(res.statusCode).toBe(200);

    const stored = await prisma.chatMessage.findFirst({
      where: { externalId: 'm4', session: { workspaceId, externalId: 'session-1' } },
    });
    expect(stored?.toolCalls).toEqual([{ name: 'web_search', isMutating: false }]);
    expect(JSON.stringify(stored?.toolCalls)).not.toContain('full conversation dump');
  });

  it('rejects the whole batch atomically when one message is invalid', async () => {
    const before = await prisma.chatSession.findFirst({
      where: { workspaceId, externalId: 'session-1' },
      include: { messages: true },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions/session-1/messages`,
      headers: auth(proToken),
      payload: {
        messages: [
          { id: 'm5', sequence: 4, role: 'user', source: 'client' },
          { id: 'm6', sequence: 5, role: 'user', source: 'client', content: 'hidden prompt' },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'chat_content_forbidden' });

    const after = await prisma.chatSession.findFirst({
      where: { workspaceId, externalId: 'session-1' },
      include: { messages: true },
    });
    // Nothing from the failed batch may be persisted, and the counter must not drift.
    expect(after?.messages.map((message) => message.externalId)).not.toContain('m5');
    expect(after?.messages).toHaveLength(before?.messages.length ?? 0);
    expect(after?.messageCount).toBe(before?.messageCount);
  });

  it('returns 404 for unknown session', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}/sessions/missing-session/messages`,
      headers: auth(proToken),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'chat_session_not_found' });
  });
});

describe('chat history APIs', () => {
  it('lists owned conversations on /v1/me and hides them from other users', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/v1/me/conversations',
      headers: auth(proToken),
    });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().items.some((item: { sessionId: string }) => item.sessionId === 'session-1')).toBe(true);

    const isolated = await app.inject({
      method: 'GET',
      url: '/v1/me/conversations',
      headers: auth(freeToken),
    });
    expect(isolated.statusCode).toBe(200);
    expect(isolated.json().items).toEqual([]);

    const session = await prisma.chatSession.findFirst({ where: { workspaceId, externalId: 'session-1' } });
    const peek = await app.inject({
      method: 'GET',
      url: `/v1/me/conversations/${session!.id}/messages`,
      headers: auth(freeToken),
    });
    expect(peek.statusCode).toBe(404);
    expect(peek.json()).toMatchObject({ error: 'chat_session_not_found' });

    const own = await app.inject({
      method: 'GET',
      url: `/v1/me/conversations/${session!.id}/messages`,
      headers: auth(proToken),
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().items.length).toBeGreaterThan(0);
  });

  it('rejects USER on staff conversations and returns owner email for staff', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/v1/staff/conversations',
      headers: auth(freeToken),
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: 'staff_role_required' });

    const staff = await register('chat-staff@example.com');
    await prisma.user.update({ where: { id: staff.userId }, data: { role: 'STAFF' } });

    const list = await app.inject({
      method: 'GET',
      url: '/v1/staff/conversations?q=hidden+prompt',
      headers: auth(staff.token),
    });
    expect(list.statusCode).toBe(200);

    const session = await prisma.chatSession.findFirst({ where: { workspaceId, externalId: 'session-1' } });
    const detail = await app.inject({
      method: 'GET',
      url: `/v1/staff/conversations/${session!.id}`,
      headers: auth(staff.token),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      sessionId: 'session-1',
      email: 'chat-pro@example.com',
      tier: 'PRO',
    });
    expect(detail.json().items.length).toBeGreaterThan(0);
    expect(JSON.stringify(detail.json())).not.toMatch(/password/i);
  });

  it('purges chat sessions older than CHAT_RETENTION_DAYS', async () => {
    const session = await prisma.chatSession.create({
      data: {
        workspaceId,
        externalId: 'expired-session',
        messages: {
          create: [{ externalId: 'old-m1', sequence: 0, role: 'user', source: 'gateway', content: 'stale' }],
        },
      },
    });
    await prisma.$executeRawUnsafe(
      `UPDATE chat_sessions SET "updatedAt" = '2020-01-01T00:00:00.000Z' WHERE id = $1`,
      session.id,
    );

    const res = await app.inject({
      method: 'POST',
      url: '/internal/tasks/chat-retention',
      headers: { 'x-strata-task-secret': createConfig().TASK_HANDLER_SECRET },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.chatSession.findUnique({ where: { id: session.id } })).toBeNull();
    expect(await prisma.chatMessage.findFirst({ where: { externalId: 'old-m1' } })).toBeNull();
  });
});
