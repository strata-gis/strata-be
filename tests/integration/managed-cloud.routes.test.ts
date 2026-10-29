import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService, type CreditsService } from '../../src/modules/credits/credits.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

let app: FastifyInstance;
let prisma: Database;
let credits: CreditsService;
let taskQueue: LocalTaskQueue;
let token = '';
let userId = '';
let accountId = '';
const providerCalls: Array<{ model: string; maxTokens?: number }> = [];
const fakeProvider: GatewayProviderAdapter = {
  async complete(input) {
    providerCalls.push({ model: input.model, maxTokens: input.maxTokens });
    return {
      text: `Adapter response for ${input.messages.at(-1)?.content ?? ''}`,
      provider: 'fake-provider',
      model: input.model,
      usage: { input_tokens: 8, output_tokens: 13 },
    };
  },
  async *stream(input) {
    providerCalls.push({ model: input.model, maxTokens: input.maxTokens });
    const base = { provider: 'fake-provider', model: input.model };
    // Anthropic-style tool_use SSE sequence, mirroring openRouterStream's shape.
    if (String(input.messages.at(-1)?.content ?? '').includes('with tools')) {
      yield { ...base, raw: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'web_search' } } };
      yield { ...base, raw: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"parks"}' } } };
      yield { ...base, raw: { type: 'content_block_stop', index: 0 } };
      yield { ...base, raw: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 8, output_tokens: 13 } }, usage: { input_tokens: 8, output_tokens: 13 } };
      return;
    }
    yield { ...base, text: `Adapter response for ${input.messages.at(-1)?.content ?? ''}` };
    yield { ...base, usage: { input_tokens: 8, output_tokens: 13 } };
  },
};

const auth = () => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = { ...createConfig(), AGENT_JOBS_ENABLED: true, GIS_WORKER_ENABLED: true };
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  taskQueue = createLocalTaskQueue(config);
  app = await createApp({ config, prisma, gatewayProviderAdapter: fakeProvider, taskQueue });
  credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE users, events, organizations, rate_limit_buckets, data_sources CASCADE',
  );
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'managed@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUnique({ where: { email: 'managed@example.com' }, include: { account: true } });
  userId = user!.id;
  accountId = user!.account!.id;
  // Drop the signup starter so this suite's credit assertions rest on the explicit grant below.
  await prisma.creditLedger.deleteMany({ where: { accountId, refType: 'signup_starter' } });
  await prisma.creditBalance.updateMany({ where: { accountId }, data: { available: 0 } });
  await credits.grant({ accountId, amount: 1000, reason: 'managed-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('B2 managed gateway + catalog + events', () => {
  it('lists models and streams a managed completion with credit settlement', async () => {
    const models = await app.inject({ method: 'GET', url: '/v1/models' });
    expect(models.statusCode).toBe(200);
    expect(models.json().items.map((item: { id: string }) => item.id)).toContain('managed-plan');
    const managed = models.json().items.find((item: { id: string }) => item.id === 'managed-plan');
    expect(managed.capabilities).toContain('tools');
    expect(managed.tierAvailability).toContain('FREE');

    const before = await credits.getBalance(userId);
    const chat = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'managed-plan', stream: true, messages: [{ role: 'user', content: 'Summarize layers' }] },
    });
    expect(chat.statusCode).toBe(200);
    expect(chat.body).toContain('content_block_delta');
    expect(chat.body).toContain('Adapter response for Summarize layers');
    expect(chat.body).toContain('message_delta');
    expect(providerCalls.at(-1)).toMatchObject({ model: 'anthropic/claude-sonnet-5.5' });
    const after = await credits.getBalance(userId);
    expect(after.available).toBeLessThan(before.available);

    const event = await prisma.event.findFirst({
      where: { userId, type: 'chat_request' },
      orderBy: { createdAt: 'desc' },
    });
    expect(event).toMatchObject({ provider: 'fake-provider', model: 'anthropic/claude-sonnet-5.5', tokens: 21 });
    expect(JSON.stringify(event?.metadata)).not.toContain('Summarize layers');

    const inbox = await prisma.workspace.findFirst({
      where: { ownerId: userId, fingerprint: 'managed-inbox' },
      include: { sessions: { include: { messages: { orderBy: { sequence: 'asc' } } } } },
    });
    expect(inbox?.name).toBe('Managed chat');
    expect(inbox?.sessions[0]?.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(inbox?.sessions[0]?.messages[0]?.content).toBe('Summarize layers');
    expect(inbox?.sessions[0]?.contentOptIn).toBe(true);
  });

  it('skips chat persistence when persist is false', async () => {
    const before = await prisma.chatMessage.count();
    const res = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        persist: false,
        messages: [{ role: 'user', content: 'Do not store this turn' }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.chatMessage.findFirst({ where: { content: 'Do not store this turn' } })).toBeNull();
    expect(await prisma.chatMessage.count()).toBe(before);
  });

  it('rejects out-of-tier models and insufficient credits with the shared envelope', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'gpt-4o', stream: false, messages: [{ role: 'user', content: 'Use bigger model' }] },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toBe('model_not_allowed');

    const empty = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: 'managed-empty@example.com', password: 'supersecret123' },
    });
    expect(empty.statusCode).toBe(201);
    // Clear the signup starter so this user genuinely has zero credits and the gateway returns 402.
    const emptyUser = await prisma.user.findUnique({ where: { email: 'managed-empty@example.com' }, include: { account: true } });
    await prisma.creditLedger.deleteMany({ where: { accountId: emptyUser!.account!.id, refType: 'signup_starter' } });
    await prisma.creditBalance.updateMany({ where: { accountId: emptyUser!.account!.id }, data: { available: 0 } });
    const noCredits = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: { authorization: `Bearer ${empty.json().accessToken}` },
      payload: { model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'No credits' }] },
    });
    expect(noCredits.statusCode).toBe(402);
    expect(noCredits.json()).toMatchObject({
      error: 'insufficient_credits',
      statusCode: 402,
      details: { purchaseUrl: TEST_PURCHASE_URL },
    });
    expect(noCredits.json().message).toContain(TEST_PURCHASE_URL);
  });

  it('rate limits the managed gateway with the tier plan bucket', async () => {
    await prisma.plan.update({ where: { tier: 'FREE' }, data: { rateLimitPerMin: 1 } });
    await prisma.rateLimitBucket.deleteMany({ where: { key: `gateway:${userId}` } });

    const first = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'first' }] },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: { model: 'managed-plan', stream: false, messages: [{ role: 'user', content: 'second' }] },
    });
    expect(second.statusCode).toBe(429);
    expect(second.json().error).toBe('rate_limited');
    await prisma.plan.update({ where: { tier: 'FREE' }, data: { rateLimitPerMin: 20 } });
    await prisma.rateLimitBucket.deleteMany({ where: { key: `gateway:${userId}` } });
  });

  it('accepts metadata-only events and rejects content-bearing events', async () => {
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: { events: [{ type: 'chat_request', model: 'managed-plan', tokens: 12 }] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ accepted: 1 });

    const bad = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(),
      payload: { events: [{ type: 'bad', metadata: { prompt: 'secret' } }] },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('B3/B4 workspaces and cloud index', () => {
  let workspaceId = '';

  it('registers a workspace and syncs session metadata only', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/v1/workspaces',
      headers: auth(),
      payload: { fingerprint: 'abc123', name: 'Demo project', settings: { indexMode: 'cloud' } },
    });
    expect(created.statusCode).toBe(200);
    workspaceId = created.json().id;

    const sessions = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions`,
      headers: auth(),
      payload: { sessions: [{ id: 's1', title: 'Review', agent: 'reviewer', messageCount: 2 }] },
    });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json().items[0]).toMatchObject({ id: 's1', title: 'Review' });
  });

  it('persists managed gateway turns into chat messages with enriched events', async () => {
    await prisma.account.update({ where: { userId }, data: { tier: 'PRO' } });

    const gatewayChat = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        workspaceId,
        sessionId: 's1',
        messages: [{ role: 'user', content: 'Persist this turn' }],
      },
    });
    expect(gatewayChat.statusCode).toBe(200);

    const session = await prisma.chatSession.findFirst({
      where: { workspaceId, externalId: 's1' },
      include: { messages: { orderBy: { sequence: 'asc' } } },
    });
    expect(session?.messages).toHaveLength(2);
    expect(session?.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    // contentOptIn defaults to true, so gateway turns persist message text unless the session opts out.
    expect(session?.messages[0]?.content).toBe('Persist this turn');
    expect(session?.messages[1]?.content).toBe('Adapter response for Persist this turn');
    expect(session?.messageCount).toBe(2);

    const event = await prisma.event.findFirst({
      where: { userId, type: 'chat_request' },
      orderBy: { createdAt: 'desc' },
    });
    const metadata = event?.metadata as Record<string, unknown>;
    expect(metadata).toMatchObject({
      workspaceId,
      sessionExternalId: 's1',
      outcome: 'ok',
    });
    expect(JSON.stringify(metadata)).not.toContain('Persist this turn');
  });

  it('captures tool calls and stop reason when persisting streamed turns', async () => {
    const gatewayChat = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: true,
        workspaceId,
        sessionId: 's1',
        messages: [{ role: 'user', content: 'Search parks with tools' }],
      },
    });
    expect(gatewayChat.statusCode).toBe(200);
    expect(gatewayChat.body).toContain('tool_use');

    const session = await prisma.chatSession.findFirst({
      where: { workspaceId, externalId: 's1' },
      include: { messages: { orderBy: { sequence: 'asc' } } },
    });
    const assistant = session?.messages.at(-1);
    expect(assistant?.role).toBe('assistant');
    expect(assistant?.stopReason).toBe('tool_use');
    expect(assistant?.toolCalls).toEqual([
      { name: 'web_search', toolUseId: 'toolu_1', outcome: 'requested', isMutating: false },
    ]);
    // The tool input JSON streamed to the client must not be persisted.
    expect(JSON.stringify(assistant?.toolCalls)).not.toContain('parks');
  });

  it('embeds, indexes, searches, and rejects geometry payloads', async () => {
    const embeddings = await app.inject({
      method: 'POST',
      url: '/v1/embeddings',
      headers: auth(),
      payload: { texts: ['roads metadata'], role: 'passage' },
    });
    expect(embeddings.statusCode).toBe(200);
    expect(embeddings.json().dimension).toBe(384);
    expect(embeddings.json().embeddings[0]).toHaveLength(384);

    const chunk = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/chunks`,
      headers: auth(),
      payload: { contentOptIn: true, chunks: [{ sourceType: 'layer', layerId: 'roads', chunkIndex: 0, text: 'roads metadata' }] },
    });
    expect(chunk.statusCode).toBe(200);
    expect(chunk.json()).toMatchObject({ upserted: 0, queued: 1 });
    expect(taskQueue.pendingCount()).toBe(1);
    await taskQueue.drain(app);

    const status = await app.inject({ method: 'GET', url: `/v1/index/${workspaceId}/status`, headers: auth() });
    expect(status.json()).toMatchObject({ chunks: 1, dimension: 384 });

    const search = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/search`,
      headers: auth(),
      payload: { query: 'roads' },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().items[0].source_type).toBe('layer');

    const forbidden = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/chunks`,
      headers: auth(),
      payload: { contentOptIn: true, chunks: [{ sourceType: 'layer', text: 'bad geometry payload', geometry: 'POINT(0 0)' }] },
    });
    expect(forbidden.statusCode).toBe(422);
    expect(forbidden.json().error).toBe('index_payload_forbidden');
  });

  it('indexes opted-in PDF, image, rules, and skills context without sensitive GIS payloads', async () => {
    const ingested = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/context`,
      headers: auth(),
      payload: {
        contentOptIn: true,
        items: [
          { sourceType: 'pdf', path: 'docs/report.pdf', text: 'zoning report constraints', mimeType: 'application/pdf' },
          { sourceType: 'image', path: 'screens/map.png', caption: 'map screenshot with road labels', mimeType: 'image/png' },
          { sourceType: 'rule', path: '.strata/rules/base.md', text: 'Always cite GIS assumptions' },
          { sourceType: 'skill', path: '.strata/skills/qgis.md', text: 'Use layer metadata before edits' },
        ],
      },
    });
    expect(ingested.statusCode).toBe(200);
    expect(ingested.json()).toMatchObject({ upserted: 0, queued: 4 });
    await taskQueue.drain(app);

    const search = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/search`,
      headers: auth(),
      payload: { query: 'zoning constraints', limit: 5 },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().items.map((item: { source_type: string }) => item.source_type)).toContain('pdf');

    const rejected = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/context`,
      headers: auth(),
      payload: { contentOptIn: true, items: [{ sourceType: 'pdf', text: 'bad', coordinates: [1, 2] }] },
    });
    expect(rejected.statusCode).toBe(422);
  });

  it('enforces KB roles, stable opt-in errors, workspace isolation, and selective purge', async () => {
    const register = async (email: string) => {
      const result = await app.inject({
        method: 'POST',
        url: '/v1/auth/register',
        payload: { email, password: 'supersecret123' },
      });
      expect(result.statusCode).toBe(201);
      return result.json().accessToken as string;
    };
    const memberToken = await register('index-member@example.com');
    const viewerToken = await register('index-viewer@example.com');
    const strangerToken = await register('index-stranger@example.com');

    for (const [email, role] of [
      ['index-member@example.com', 'member'],
      ['index-viewer@example.com', 'viewer'],
    ] as const) {
      const added = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${workspaceId}/members`,
        headers: auth(),
        payload: { email, role },
      });
      expect(added.statusCode).toBe(200);
    }

    const ownerFile = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/files`,
      headers: auth(),
      payload: {
        title: 'Owner notes',
        path: 'notes/owner.md',
        mimeType: 'text/markdown',
        sourceType: 'file',
        text: 'owner-only-zoning-marker',
        contentOptIn: true,
      },
    });
    expect(ownerFile.statusCode).toBe(202);

    const memberFile = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/files/from-chat`,
      headers: { authorization: `Bearer ${memberToken}` },
      payload: {
        title: 'Promoted chat note',
        path: 'promoted.csv',
        mimeType: 'text/csv',
        sourceType: 'file',
        text: 'member-promoted-parcel-marker',
        contentOptIn: true,
        chatSessionId: 'desktop-session',
        chatMessageId: 'desktop-message',
      },
    });
    expect(memberFile.statusCode).toBe(202);
    expect(memberFile.json().file.source).toBe('chat_promote');

    const viewerWrite = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/files`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: {
        title: 'Forbidden',
        mimeType: 'text/plain',
        sourceType: 'file',
        text: 'viewer must not write',
        contentOptIn: true,
      },
    });
    expect(viewerWrite.statusCode).toBe(403);
    expect(viewerWrite.json().error).toBe('workspace_permission_denied');

    const missingOptIn = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/files`,
      headers: auth(),
      payload: {
        title: 'No consent',
        mimeType: 'text/plain',
        sourceType: 'file',
        text: 'must be rejected',
        contentOptIn: false,
      },
    });
    expect(missingOptIn.statusCode).toBe(422);
    expect(missingOptIn.json().error).toBe('content_opt_in_required');

    const unsafePath = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/files/from-chat`,
      headers: auth(),
      payload: {
        title: 'Unsafe path',
        path: '/Users/private/source.md',
        mimeType: 'text/markdown',
        sourceType: 'file',
        text: 'must be rejected',
        contentOptIn: true,
      },
    });
    expect(unsafePath.statusCode).toBe(422);
    expect(unsafePath.json().error).toBe('index_path_forbidden');

    await taskQueue.drain(app);

    const viewerList = await app.inject({
      method: 'GET',
      url: `/v1/index/${workspaceId}/files`,
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerList.statusCode).toBe(200);
    expect(viewerList.json().items.map((file: { id: string }) => file.id)).toEqual(
      expect.arrayContaining([ownerFile.json().file.id, memberFile.json().file.id]),
    );
    expect(viewerList.json().items.map((file: { status: string }) => file.status)).not.toContain('pending');

    const viewerSearch = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/search`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { query: 'member promoted parcel', limit: 10 },
    });
    expect(viewerSearch.statusCode).toBe(200);
    expect(viewerSearch.json().items.map((item: { file_id: string }) => item.file_id)).toContain(memberFile.json().file.id);

    const strangerRead = await app.inject({
      method: 'GET',
      url: `/v1/index/${workspaceId}/status`,
      headers: { authorization: `Bearer ${strangerToken}` },
    });
    expect(strangerRead.statusCode).toBe(404);

    const viewerDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/index/${workspaceId}/files/${ownerFile.json().file.id}`,
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerDelete.statusCode).toBe(403);

    const memberDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/index/${workspaceId}/files/${ownerFile.json().file.id}`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(memberDelete.statusCode).toBe(202);
    await taskQueue.drain(app);

    const afterDelete = await app.inject({
      method: 'POST',
      url: `/v1/index/${workspaceId}/search`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { query: 'owner zoning marker', limit: 50 },
    });
    expect(afterDelete.statusCode).toBe(200);
    expect(afterDelete.json().items.map((item: { file_id: string }) => item.file_id)).not.toContain(ownerFile.json().file.id);
    expect(afterDelete.json().items.map((item: { file_id: string }) => item.file_id)).toContain(memberFile.json().file.id);
  });

  it('tombstones a workspace before asynchronously purging it', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/v1/workspaces',
      headers: auth(),
      payload: { fingerprint: 'purge-workspace', name: 'Workspace to purge' },
    });
    expect(created.statusCode).toBe(200);
    const purgeWorkspaceId = created.json().id as string;

    const accepted = await app.inject({
      method: 'DELETE',
      url: `/v1/workspaces/${purgeWorkspaceId}`,
      headers: auth(),
    });
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json().status).toBe('deleting');

    const tombstoned = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${purgeWorkspaceId}`,
      headers: auth(),
    });
    expect(tombstoned.statusCode).toBe(404);

    await taskQueue.drain(app);
    await expect(prisma.workspace.findUnique({ where: { id: purgeWorkspaceId } })).resolves.toBeNull();
  });
});

describe('B5-B7 agents, enterprise, public API', () => {
  it('serves agent policy and rejects client-written audit events', async () => {
    const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
    expect(policy.statusCode).toBe(200);
    expect(policy.json().allowedModels).toContain('managed-plan');

    const audit = await app.inject({
      method: 'POST',
      url: '/v1/audit',
      headers: auth(),
      payload: { type: 'tool_used', toolName: 'search_workspace', outcome: 'ok' },
    });
    expect(audit.statusCode).toBe(404);

    const denied = await app.inject({
      method: 'POST',
      url: '/ai/messages',
      headers: auth(),
      payload: {
        model: 'managed-plan',
        stream: false,
        messages: [{ role: 'user', content: 'Plan this' }],
        tools: [{ name: 'unknown_future_tool' }],
      },
    });
    // The unknown tool is dropped from the turn, not the turn itself; the denial is still audited.
    expect(denied.statusCode).toBe(200);
    const event = await prisma.auditEvent.findFirst({
      where: { userId, type: 'policy_denied', toolName: 'unknown_future_tool' },
      orderBy: { createdAt: 'desc' },
    });
    expect(event).toMatchObject({ outcome: 'denied' });
    expect(JSON.stringify(event?.metadata)).not.toContain('Plan this');
  });

  it('runs local-test web search as a policy-gated managed tool', async () => {
    const result = await app.inject({
      method: 'POST',
      url: '/v1/tools/web-search',
      headers: auth(),
      payload: { query: 'QGIS zoning constraints', limit: 2 },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().tool).toBe('web_search');
    expect(result.json().creditsCharged).toBe(2);
    expect(result.json().items[0]).toMatchObject({
      title: 'Local web result for QGIS zoning constraints',
      url: 'https://example.invalid/search-result',
    });

    const planned = await app.inject({
      method: 'POST',
      url: '/v1/tools/web-search',
      headers: auth(),
      payload: { query: 'QGIS zoning constraints', agent_mode: 'plan' },
    });
    expect(planned.statusCode).toBe(403);
    expect(planned.json().error).toBe('agent_mode_forbids_tools');
  });

  it('rejects web search with 402 when the account has no credits', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: 'managed-broke@example.com', password: 'supersecret123' },
    });
    expect(res.statusCode).toBe(201);
    // Clear the signup starter so the account genuinely has zero credits.
    const brokeUser = await prisma.user.findUnique({ where: { email: 'managed-broke@example.com' }, include: { account: true } });
    await prisma.creditLedger.deleteMany({ where: { accountId: brokeUser!.account!.id, refType: 'signup_starter' } });
    await prisma.creditBalance.updateMany({ where: { accountId: brokeUser!.account!.id }, data: { available: 0 } });
    const result = await app.inject({
      method: 'POST',
      url: '/v1/tools/web-search',
      headers: { authorization: `Bearer ${res.json().accessToken}` },
      payload: { query: 'QGIS zoning constraints', limit: 2 },
    });
    expect(result.statusCode).toBe(402);
    expect(result.json()).toMatchObject({
      error: 'insufficient_credits',
      statusCode: 402,
      details: { purchaseUrl: TEST_PURCHASE_URL },
    });
    expect(result.json().message).toContain(TEST_PURCHASE_URL);
  });

  it('classifies catalog search sources and filters unknown hosts by default', async () => {
    const trustedOnly = await app.inject({
      method: 'POST',
      url: '/v1/tools/catalog-search',
      headers: auth(),
      payload: { query: 'administrative boundaries', limit: 2 },
    });
    expect(trustedOnly.statusCode).toBe(200);
    expect(trustedOnly.json()).toMatchObject({ tool: 'catalog_search', items: [] });

    const unfiltered = await app.inject({
      method: 'POST',
      url: '/v1/tools/catalog-search',
      headers: auth(),
      payload: { query: 'administrative boundaries', limit: 2, trustedOnly: false },
    });
    expect(unfiltered.statusCode).toBe(200);
    expect(unfiltered.json().items[0]).toMatchObject({
      sourceHost: 'example.invalid',
      trustLevel: 'unknown',
    });
  });

  it('creates orgs, API keys, and queued GIS runs', async () => {
    const org = await app.inject({
      method: 'POST',
      url: '/v1/orgs',
      headers: auth(),
      payload: { name: 'Team Strata', policy: { dataResidency: 'EU' } },
    });
    expect(org.statusCode).toBe(200);
    const orgId = org.json().id;

    const policy = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/policy`,
      headers: auth(),
      payload: { policy: { remoteEmbeddings: false } },
    });
    expect(policy.statusCode).toBe(200);

    const key = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: auth(),
      payload: { name: 'ci', scopes: ['gis:run'] },
    });
    expect(key.statusCode).toBe(200);
    expect(key.json().token).toMatch(/^strata_pk_/);

    const run = await app.inject({
      method: 'POST',
      url: '/v1/gis-runs',
      headers: { ...auth(), 'idempotency-key': 'managed-gis-run' },
      payload: { workspaceId: (await app.inject({ method: 'POST', url: '/v1/workspaces', headers: auth(),
        payload: { fingerprint: 'managed-gis-run', name: 'Managed GIS run' } })).json().id,
      kind: 'agent:demo_area_report', maxCredits: 5, payload: { bbox: [9.18, 45.46, 9.2, 45.48] } },
    });
    expect(run.statusCode).toBe(200);
    expect(run.json().status).toBe('queued');
  });
});
