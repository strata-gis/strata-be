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

async function createWorkspace(token: string, fingerprint: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/workspaces',
    headers: auth(token),
    payload: { fingerprint, name: 'Rules & Skills project' },
  });
  expect(res.statusCode).toBe(200);
  return res.json().id as string;
}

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

describe('agent rules & skills CRUD', () => {
  it('creates, lists, updates and deletes rules scoped to a workspace', async () => {
    const owner = await register('rules-owner@example.com');
    const stranger = await register('rules-stranger@example.com');
    const workspaceId = await createWorkspace(owner.token, 'rules-project-sha1');

    const created = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/rules`,
      headers: auth(owner.token),
      payload: { slug: 'base', name: 'Base rule', description: 'Always-on baseline', content: '# Base\nAlways be helpful.' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ slug: 'base', alwaysApply: true, enabled: true });
    const ruleId = created.json().id as string;

    const duplicate = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/rules`,
      headers: auth(owner.token),
      payload: { slug: 'base', name: 'Duplicate', content: 'x' },
    });
    expect(duplicate.statusCode).toBe(409);

    const list = await app.inject({ method: 'GET', url: `/v1/workspaces/${workspaceId}/rules`, headers: auth(owner.token) });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);

    const patched = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${workspaceId}/rules/${ruleId}`,
      headers: auth(owner.token),
      payload: { alwaysApply: false, globs: ['*.qgz', '*.gpkg'] },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ alwaysApply: false, globs: ['*.qgz', '*.gpkg'] });

    const strangerList = await app.inject({ method: 'GET', url: `/v1/workspaces/${workspaceId}/rules`, headers: auth(stranger.token) });
    expect(strangerList.statusCode).toBe(404);

    const deleted = await app.inject({ method: 'DELETE', url: `/v1/workspaces/${workspaceId}/rules/${ruleId}`, headers: auth(owner.token) });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ success: true });

    const deleteAgain = await app.inject({ method: 'DELETE', url: `/v1/workspaces/${workspaceId}/rules/${ruleId}`, headers: auth(owner.token) });
    expect(deleteAgain.statusCode).toBe(404);
  });

  it('rejects unauthenticated and malformed rule requests', async () => {
    const owner = await register('rules-guard-owner@example.com');
    const workspaceId = await createWorkspace(owner.token, 'rules-guard-project-sha1');

    const unauthenticated = await app.inject({ method: 'GET', url: `/v1/workspaces/${workspaceId}/rules` });
    expect(unauthenticated.statusCode).toBe(401);

    const missingRequiredFields = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/rules`,
      headers: auth(owner.token),
      payload: { slug: 'no-name-or-content' },
    });
    expect(missingRequiredFields.statusCode).toBe(400);

    const unknownWorkspace = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/nonexistent-workspace-id/rules`,
      headers: auth(owner.token),
      payload: { slug: 'x', name: 'X', content: 'x' },
    });
    expect(unknownWorkspace.statusCode).toBe(404);
  });

  it('creates, lists, updates and deletes skills scoped to a workspace', async () => {
    const owner = await register('skills-owner@example.com');
    const workspaceId = await createWorkspace(owner.token, 'skills-project-sha1');

    const created = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/skills`,
      headers: auth(owner.token),
      payload: {
        slug: 'qgis-styling',
        name: 'QGIS styling',
        description: 'Use when the user asks to style a vector layer',
        content: '# QGIS styling\nUse graduated symbology for numeric fields.',
      },
    });
    expect(created.statusCode).toBe(200);
    const skillId = created.json().id as string;
    expect(created.json()).toMatchObject({ slug: 'qgis-styling', enabled: true });

    const patched = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${workspaceId}/skills/${skillId}`,
      headers: auth(owner.token),
      payload: { enabled: false },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().enabled).toBe(false);

    const list = await app.inject({ method: 'GET', url: `/v1/workspaces/${workspaceId}/skills`, headers: auth(owner.token) });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);

    const deleted = await app.inject({ method: 'DELETE', url: `/v1/workspaces/${workspaceId}/skills/${skillId}`, headers: auth(owner.token) });
    expect(deleted.statusCode).toBe(200);
  });

  it('rejects duplicate skill slugs and updates on an unknown skill', async () => {
    const owner = await register('skills-guard-owner@example.com');
    const workspaceId = await createWorkspace(owner.token, 'skills-guard-project-sha1');

    const created = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/skills`,
      headers: auth(owner.token),
      payload: { slug: 'export', name: 'Export', description: 'desc', content: 'body' },
    });
    expect(created.statusCode).toBe(200);

    const duplicate = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/skills`,
      headers: auth(owner.token),
      payload: { slug: 'export', name: 'Export duplicate', description: 'desc', content: 'body' },
    });
    expect(duplicate.statusCode).toBe(409);

    const updateUnknown = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${workspaceId}/skills/nonexistent-skill-id`,
      headers: auth(owner.token),
      payload: { enabled: false },
    });
    expect(updateUnknown.statusCode).toBe(404);
  });
});
