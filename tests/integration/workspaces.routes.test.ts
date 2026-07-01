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
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('workspaces sharing and metadata sync', () => {
  it('allows owner/member access while keeping strangers out', async () => {
    const owner = await register('workspace-owner@example.com');
    const member = await register('workspace-member@example.com');
    const stranger = await register('workspace-stranger@example.com');

    const created = await app.inject({
      method: 'POST',
      url: '/v1/workspaces',
      headers: auth(owner.token),
      payload: { fingerprint: 'project-sha1', name: 'Shared project', settings: { sync: 'metadata' } },
    });
    expect(created.statusCode).toBe(200);
    const workspaceId = created.json().id as string;
    expect(created.json()).toMatchObject({ role: 'owner', fingerprint: 'project-sha1' });

    const addMember = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/members`,
      headers: auth(owner.token),
      payload: { email: 'workspace-member@example.com', role: 'member' },
    });
    expect(addMember.statusCode).toBe(200);
    const memberRow = addMember.json().items[0];
    expect(memberRow).toMatchObject({ userId: member.userId, email: 'workspace-member@example.com' });

    const memberGet = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}`,
      headers: auth(member.token),
    });
    expect(memberGet.statusCode).toBe(200);
    expect(memberGet.json()).toMatchObject({ role: 'member', name: 'Shared project' });

    const memberList = await app.inject({ method: 'GET', url: '/v1/workspaces', headers: auth(member.token) });
    expect(memberList.statusCode).toBe(200);
    expect(memberList.json().items.map((item: { id: string }) => item.id)).toContain(workspaceId);

    const strangerGet = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}`,
      headers: auth(stranger.token),
    });
    expect(strangerGet.statusCode).toBe(404);

    const memberPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${workspaceId}`,
      headers: auth(member.token),
      payload: { name: 'Member rename' },
    });
    expect(memberPatch.statusCode).toBe(404);

    const sync = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions`,
      headers: auth(member.token),
      payload: { sessions: [{ id: 's1', title: 'Planning', agent: 'planner', messageCount: 3 }] },
    });
    expect(sync.statusCode).toBe(200);
    expect(sync.json().items[0]).toMatchObject({ id: 's1', title: 'Planning', contentOptIn: false });

    const contentBearing = await app.inject({
      method: 'PUT',
      url: `/v1/workspaces/${workspaceId}/sessions`,
      headers: auth(member.token),
      payload: { sessions: [{ id: 's2', title: 'Leak', content: 'prompt text' }] },
    });
    expect(contentBearing.statusCode).toBe(400);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/v1/workspaces/${workspaceId}/members/${memberRow.id}`,
      headers: auth(owner.token),
    });
    expect(removed.statusCode).toBe(200);

    const afterRemove = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}`,
      headers: auth(member.token),
    });
    expect(afterRemove.statusCode).toBe(404);
  });
});
