import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';

// Strata Desktop sends one agentClientSessionId per app launch and one
// session_id ("strata:<epoch>:<conversationId>") per conversation.
const LAUNCH_ID = 'desktop-launch-1';
const CONVERSATION_A = 'strata:epoch-1:conversation-a';
const CONVERSATION_B = 'strata:epoch-1:conversation-b';

let app: FastifyInstance;
let prisma: Database;
let token = '';
let userId = '';

const promptOf = (messages: Array<{ content: unknown }>) => String(messages.at(-1)?.content ?? '');
const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    return {
      text: `Reply to ${promptOf(input.messages)}`,
      provider: 'fake-provider',
      model: input.model,
      usage: { input_tokens: 2, output_tokens: 3 },
    };
  },
  async *stream(input) {
    const base = { provider: 'fake-provider', model: input.model };
    yield { ...base, text: `Reply to ${promptOf(input.messages)}` };
    yield { ...base, usage: { input_tokens: 2, output_tokens: 3 } };
  },
};

async function send(prompt: string, ids: { session_id?: string; agentClientSessionId?: string; sessionId?: string }, stream = false) {
  const res = await app.inject({
    method: 'POST',
    url: '/ai/messages',
    headers: { authorization: `Bearer ${token}` },
    payload: { model: 'managed-plan', stream, messages: [{ role: 'user', content: prompt }], ...ids },
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function inboxSession(externalId: string) {
  return prisma.chatSession.findFirst({
    where: { externalId, workspace: { ownerId: userId, fingerprint: 'managed-inbox' } },
    include: { messages: { orderBy: { sequence: 'asc' } } },
  });
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, gatewayProviderAdapter: fakeProvider });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, rate_limit_buckets CASCADE');
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'persist-session@example.test', password: 'synthetic-test-password' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  userId = (await prisma.user.findUniqueOrThrow({ where: { email: 'persist-session@example.test' } })).id;
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('gateway persistence session grouping', () => {
  it('keeps two desktop conversations from one launch in separate chat sessions', async () => {
    await send('First question in A', { agentClientSessionId: LAUNCH_ID, session_id: CONVERSATION_A });
    await send('First question in B', { agentClientSessionId: LAUNCH_ID, session_id: CONVERSATION_B }, true);
    await send('Follow-up in A', { agentClientSessionId: LAUNCH_ID, session_id: CONVERSATION_A });

    expect(await inboxSession(LAUNCH_ID)).toBeNull();

    const a = await inboxSession(CONVERSATION_A);
    expect(a?.title).toBe('First question in A');
    expect(a?.messageCount).toBe(4);
    expect(a?.messages.map((message) => message.sequence)).toEqual([0, 1, 2, 3]);
    expect(a?.messages.map((message) => message.content)).toEqual([
      'First question in A',
      'Reply to First question in A',
      'Follow-up in A',
      'Reply to Follow-up in A',
    ]);

    const b = await inboxSession(CONVERSATION_B);
    expect(b?.title).toBe('First question in B');
    expect(b?.messageCount).toBe(2);
    expect(b?.messages.map((message) => message.sequence)).toEqual([0, 1]);
    expect(b?.messages[0]?.content).toBe('First question in B');

    const listed = await app.inject({ method: 'GET', url: '/v1/me/conversations', headers: { authorization: `Bearer ${token}` } });
    expect(listed.statusCode).toBe(200);
    const bySession = Object.fromEntries(
      listed.json().items.map((item: { sessionId: string; messageCount: number }) => [item.sessionId, item.messageCount]),
    );
    expect(bySession).toEqual({ [CONVERSATION_A]: 4, [CONVERSATION_B]: 2 });

    const event = await prisma.event.findFirst({ where: { userId, type: 'chat_request' }, orderBy: { createdAt: 'desc' } });
    // Analytics keep the launch id for agent correlation, but key the turn by conversation.
    expect(event?.metadata).toMatchObject({ sessionExternalId: CONVERSATION_A, agentClientSessionId: LAUNCH_ID });
  });

  it('falls back to agentClientSessionId when session_id is absent', async () => {
    await send('Launch-only turn', { agentClientSessionId: 'legacy-launch-2' });
    const session = await inboxSession('legacy-launch-2');
    expect(session?.messages.map((message) => message.content)).toEqual(['Launch-only turn', 'Reply to Launch-only turn']);
  });

  it('lets an explicit cloud sessionId win over both client ids', async () => {
    await send('Explicit cloud session', { sessionId: 'cloud-session-1', agentClientSessionId: LAUNCH_ID, session_id: CONVERSATION_A });
    const session = await inboxSession('cloud-session-1');
    expect(session?.messageCount).toBe(2);
    expect((await inboxSession(CONVERSATION_A))?.messageCount).toBe(4);
  });
});
