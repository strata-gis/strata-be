import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';

const TURNS = 6;

let app: FastifyInstance;
let prisma: Database;
let token = '';
let userId = '';

// Holds provider calls until `expected` requests are in flight, then releases
// them together so their chat persistence writes overlap. The timeout keeps a
// request that never reaches the provider from hanging the suite.
let barrier: { arrived: number; expected: number; open: () => void; opened: Promise<void> } | undefined;

function armBarrier(expected: number) {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  setTimeout(open, 5_000).unref();
  barrier = { arrived: 0, expected, open, opened };
}

async function waitAtBarrier() {
  if (!barrier) return;
  barrier.arrived += 1;
  if (barrier.arrived >= barrier.expected) barrier.open();
  await barrier.opened;
}

const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    await waitAtBarrier();
    const prompt = String(input.messages.at(-1)?.content ?? '');
    if (prompt.startsWith('fail')) throw new Error('synthetic upstream failure');
    return {
      text: `Reply to ${prompt}`,
      provider: 'fake-provider',
      model: input.model,
      usage: { input_tokens: 2, output_tokens: 3 },
    };
  },
  async *stream() {
    throw new Error('stream should not run');
  },
};

function sendTurn(sessionId: string, prompt: string) {
  return app.inject({
    method: 'POST',
    url: '/ai/messages',
    headers: { authorization: `Bearer ${token}` },
    payload: { model: 'managed-plan', stream: false, session_id: sessionId, messages: [{ role: 'user', content: prompt }] },
  });
}

async function sendConcurrentTurns(sessionId: string, prompts: string[]) {
  armBarrier(prompts.length);
  try {
    return await Promise.all(prompts.map((prompt) => sendTurn(sessionId, prompt)));
  } finally {
    barrier = undefined;
  }
}

async function loadSession(externalId: string) {
  return prisma.chatSession.findFirstOrThrow({
    where: { externalId, workspace: { ownerId: userId } },
    include: { messages: { orderBy: { sequence: 'asc' } } },
  });
}

async function expectGaplessLog(externalId: string, expectedRows: number) {
  const session = await loadSession(externalId);
  expect(session.messages.map((message) => message.sequence)).toEqual([...Array(expectedRows).keys()]);
  expect(session.messageCount).toBe(expectedRows);
  // Each turn keeps its user row next to its assistant or error row.
  const sequenceByExternalId = new Map(session.messages.map((message) => [message.externalId, message.sequence]));
  for (const message of session.messages.filter((row) => row.externalId.endsWith(':user'))) {
    const requestId = message.externalId.replace(/:user$/, '');
    const reply = sequenceByExternalId.get(`${requestId}:assistant`) ?? sequenceByExternalId.get(`${requestId}:error`);
    expect(reply).toBe(message.sequence + 1);
  }
}

async function pageAllMessages(externalId: string, limit: number) {
  const sequences: number[] = [];
  let afterSequence = -1;
  for (;;) {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/me/conversations/${externalId}/messages?afterSequence=${afterSequence}&limit=${limit}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const page = res.json() as { items: Array<{ sequence: number }>; hasMore: boolean };
    sequences.push(...page.items.map((item) => item.sequence));
    if (!page.hasMore) return sequences;
    afterSequence = page.items.at(-1)!.sequence;
  }
}

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, gatewayProviderAdapter: fakeProvider });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, audit_events, rate_limit_buckets CASCADE');
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'sequence-race@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUniqueOrThrow({ where: { email: 'sequence-race@example.com' }, include: { account: true } });
  userId = user.id;
  const credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: 'https://app.getstrata.org/account/crediti',
  });
  await credits.grant({ accountId: user.account!.id, amount: 10_000, reason: 'sequence-race-test' });
  // Create the managed inbox up front so every case below races on the session, not the workspace.
  expect((await sendTurn('inbox-warmup', 'Warm up the inbox')).statusCode).toBe(200);
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('concurrent gateway turns on one chat session', () => {
  it('appends gapless, unique sequences to an existing session', async () => {
    expect((await sendTurn('existing-session', 'First turn')).statusCode).toBe(200);
    const prompts = Array.from({ length: TURNS }, (_, index) => (index % 3 === 2 ? `fail ${index}` : `Parallel ${index}`));
    const responses = await sendConcurrentTurns('existing-session', prompts);

    const failures = prompts.filter((prompt) => prompt.startsWith('fail')).length;
    expect(responses.filter((res) => res.statusCode === 200)).toHaveLength(TURNS - failures);
    // Seed turn + 2 rows per turn: a failed turn stores its prompt beside the error row.
    const expectedRows = 2 + TURNS * 2;
    await expectGaplessLog('existing-session', expectedRows);
    expect(await pageAllMessages('existing-session', 3)).toEqual([...Array(expectedRows).keys()]);
  });

  it('appends gapless, unique sequences to a session created by the racing turns', async () => {
    const prompts = Array.from({ length: TURNS }, (_, index) => `Fresh ${index}`);
    const responses = await sendConcurrentTurns('fresh-session', prompts);

    expect(responses.map((res) => res.statusCode)).toEqual(prompts.map(() => 200));
    await expectGaplessLog('fresh-session', TURNS * 2);
  });
});
