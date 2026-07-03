import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;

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
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, organizations, audit_events, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('team and enterprise foundations', () => {
  it('manages seats, members, pooled credits, SSO, and audit export', async () => {
    const admin = await register('enterprise-admin@example.com');
    const member = await register('enterprise-member@example.com');
    const extra = await register('enterprise-extra@example.com');

    const org = await app.inject({
      method: 'POST',
      url: '/v1/orgs',
      headers: auth(admin.token),
      payload: { name: 'Enterprise GIS', policy: { seatsLimit: 2 } },
    });
    expect(org.statusCode).toBe(200);
    const orgId = org.json().id as string;
    expect(org.json()).toMatchObject({ seatsLimit: 2, pooledCredits: 0 });

    const addMember = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${orgId}/members`,
      headers: auth(admin.token),
      payload: { email: 'enterprise-member@example.com', role: 'member' },
    });
    expect(addMember.statusCode).toBe(200);
    expect(addMember.json().items.map((item: { userId: string }) => item.userId)).toContain(member.userId);

    const overSeat = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${orgId}/members`,
      headers: auth(admin.token),
      payload: { email: 'enterprise-extra@example.com', role: 'member' },
    });
    expect(overSeat.statusCode).toBe(400);
    expect(overSeat.json().error).toBe('seat_limit_exceeded');

    const seats = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/seats`,
      headers: auth(admin.token),
      payload: { seatsLimit: 3 },
    });
    expect(seats.statusCode).toBe(200);
    expect(seats.json().seatsLimit).toBe(3);

    const addExtra = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${orgId}/members`,
      headers: auth(admin.token),
      payload: { email: 'enterprise-extra@example.com', role: 'member' },
    });
    expect(addExtra.statusCode).toBe(200);
    expect(addExtra.json().items).toHaveLength(3);

    const pooled = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/pooled-credits`,
      headers: auth(admin.token),
      payload: { pooledCredits: 5000 },
    });
    expect(pooled.statusCode).toBe(200);
    expect(pooled.json().pooledCredits).toBe(5000);

    const sso = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/sso`,
      headers: auth(admin.token),
      payload: { ssoEnabled: true, samlEntityId: 'https://idp.example/saml', scimEnabled: true },
    });
    expect(sso.statusCode).toBe(200);
    expect(sso.json().sso).toMatchObject({ ssoEnabled: true, scimEnabled: true });

    const deniedPolicy = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${orgId}/policy`,
      headers: auth(member.token),
      payload: { policy: { remoteEmbeddings: false } },
    });
    expect(deniedPolicy.statusCode).toBe(404);

    const audit = await app.inject({
      method: 'POST',
      url: '/v1/audit',
      headers: auth(member.token),
      payload: { type: 'tool_used', toolName: 'search_workspace', outcome: 'ok', metadata: { mode: 'reviewer' } },
    });
    expect(audit.statusCode).toBe(200);

    const exportRes = await app.inject({
      method: 'GET',
      url: `/v1/orgs/${orgId}/audit-export`,
      headers: auth(admin.token),
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.json().items.some((item: { userId: string }) => item.userId === member.userId)).toBe(true);
  });
});
