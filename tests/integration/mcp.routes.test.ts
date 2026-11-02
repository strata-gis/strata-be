import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import { CURATED_MCP_SERVERS } from '../../src/modules/mcp/mcp.service.js';

const TEST_PURCHASE_URL = 'https://app.getstrata.org/account/crediti';

let app: FastifyInstance;
let prisma: Database;
let token = '';

const mcpFetch = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes('nominatim.openstreetmap.org')) {
    return new Response(JSON.stringify([
      { display_name: 'Ferrara, Emilia-Romagna, Italy', lat: '44.835', lon: '11.619', type: 'city', importance: 0.8 },
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('not found', { status: 404 });
});

const auth = () => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma, mcpFetch });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, user_mcp_servers, mcp_servers, audit_events, rate_limit_buckets CASCADE');
  for (const server of CURATED_MCP_SERVERS) {
    await prisma.mcpServer.upsert({ where: { slug: server.slug }, create: server, update: server });
  }
  await prisma.toolPrice.upsert({ where: { toolName: 'mcp_call' }, create: { toolName: 'mcp_call', credits: 1 }, update: { credits: 1 } });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email: 'mcp@example.com', password: 'supersecret123' },
  });
  expect(res.statusCode).toBe(201);
  token = res.json().accessToken;
  const user = await prisma.user.findUnique({ where: { email: 'mcp@example.com' }, include: { account: true } });
  const credits = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: TEST_PURCHASE_URL,
  });
  await credits.grant({ accountId: user!.account!.id, amount: 100, reason: 'mcp-test' });
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('MCP gateway', () => {
  it('lists curated servers and includes Nominatim in the managed policy', async () => {
    const servers = await app.inject({ method: 'GET', url: '/v1/mcp/servers', headers: auth() });
    expect(servers.statusCode).toBe(200);
    expect(servers.json().items.map((item: { slug: string }) => item.slug)).toEqual(expect.arrayContaining(['nominatim', 'stac']));

    const policy = await app.inject({ method: 'GET', url: '/v1/agents/policy', headers: auth() });
    expect(policy.statusCode).toBe(200);
    expect(policy.json().toolCatalogVersion).toBe(12);
    expect(policy.json().mcpTools.map((tool: { name: string }) => tool.name)).toContain('mcp__nominatim__geocode');
    expect(policy.json().allowedTools).not.toContain('mcp__nominatim__geocode');
  });

  it('geocodes through the managed mcp-call gateway', async () => {
    const result = await app.inject({
      method: 'POST',
      url: '/v1/tools/mcp-call',
      headers: auth(),
      payload: { name: 'mcp__nominatim__geocode', arguments: { query: 'Ferrara' } },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().tool).toBe('mcp__nominatim__geocode');
    expect(result.json().creditsCharged).toBe(1);
    expect(String(result.json().output)).toContain('Ferrara');
    expect(String(result.json().output)).toContain('<untrusted-data');
    expect(mcpFetch).toHaveBeenCalled();
  });

  it('runs a call once per idempotency key and replays it to a retry', async () => {
    const calls = mcpFetch.mock.calls.length;
    const payload = { name: 'mcp__nominatim__geocode', arguments: { query: 'Ferrara' }, idempotencyKey: 'strata-call_1-0123456789abcdef' };
    const first = await app.inject({ method: 'POST', url: '/v1/tools/mcp-call', headers: auth(), payload });
    // A client that timed out sends the same key again, this time as the header.
    const retry = await app.inject({
      method: 'POST',
      url: '/v1/tools/mcp-call',
      headers: { ...auth(), 'idempotency-key': payload.idempotencyKey },
      payload: { name: payload.name, arguments: payload.arguments },
    });
    expect(first.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ output: first.json().output, creditsCharged: 0, replayed: true });
    expect(mcpFetch.mock.calls.length).toBe(calls + 1);

    const reused = await app.inject({
      method: 'POST',
      url: '/v1/tools/mcp-call',
      headers: auth(),
      payload: { name: 'mcp__stac__search', arguments: {}, idempotencyKey: payload.idempotencyKey },
    });
    expect(reused.statusCode).toBe(422);
    expect(reused.json().error).toBe('idempotency_key_reused');
  });

  it('rejects an invalid MCP tool name', async () => {
    const result = await app.inject({
      method: 'POST',
      url: '/v1/tools/mcp-call',
      headers: auth(),
      payload: { name: 'geocode', arguments: { query: 'Ferrara' } },
    });
    expect(result.statusCode).toBe(422);
  });
});
