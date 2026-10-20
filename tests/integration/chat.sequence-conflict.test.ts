import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;
let token = '';
let workspaceId = '';

const auth = () => ({ authorization: `Bearer ${token}` });

function putMessages(messages: Array<{ id: string; sequence: number }>) {
  return app.inject({
    method: 'PUT',
    url: `/v1/workspaces/${workspaceId}/sessions/sequence-session/messages`,
    headers: auth(),
    payload: { messages: messages.map((message) => ({ ...message, role: 'user', source: 'client' })) },
  });
}

function loadSession() {
  return prisma.chatSession.findFirstOrThrow({
    where: { workspaceId, externalId: 'sequence-session' },
    include: { messages: { orderBy: { sequence: 'asc' } } },
  });
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');

  const registered = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'chat-sequence-conflict@example.com', password: 'supersecret123' },
  });
  expect(registered.statusCode).toBe(201);
  token = registered.json().accessToken as string;
  await prisma.account.updateMany({
    where: { user: { email: 'chat-sequence-conflict@example.com' } },
    data: { tier: 'PRO' },
  });

  const workspace = await app.inject({
    method: 'POST',
    url: '/v1/workspaces',
    headers: auth(),
    payload: { fingerprint: 'chat-sequence-project', name: 'Sequence project' },
  });
  workspaceId = workspace.json().id as string;
  const sessions = await app.inject({
    method: 'PUT',
    url: `/v1/workspaces/${workspaceId}/sessions`,
    headers: auth(),
    payload: { sessions: [{ id: 'sequence-session', messageCount: 0, contentOptIn: false }] },
  });
  expect(sessions.statusCode).toBe(200);
  expect((await putMessages([{ id: 'm1', sequence: 0 }, { id: 'm2', sequence: 1 }])).statusCode).toBe(200);
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('chat message sequences', () => {
  it('accepts a resync of stored messages with their own sequences', async () => {
    const res = await putMessages([{ id: 'm1', sequence: 0 }, { id: 'm2', sequence: 1 }]);
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((item: { id: string }) => item.id)).toEqual(['m1', 'm2']);
  });

  it('rejects a new id on a used sequence with 409 and keeps the batch out', async () => {
    const res = await putMessages([{ id: 'm3', sequence: 2 }, { id: 'm-reuse', sequence: 0 }]);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'chat_message_conflict', statusCode: 409 });

    const session = await loadSession();
    expect(session.messages.map((message) => [message.externalId, message.sequence])).toEqual([['m1', 0], ['m2', 1]]);
    expect(session.messageCount).toBe(2);
  });
});
