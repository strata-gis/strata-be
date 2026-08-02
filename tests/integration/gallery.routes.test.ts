import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;

async function register(email: string): Promise<{ token: string; userId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email, password: 'supersecret123' },
  });
  expect(response.statusCode).toBe(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: response.json().accessToken as string, userId: user.id };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const source = {
  kind: 'paper',
  url: 'https://example.org/open-paper',
  title: 'Open urban forestry method',
  doi: '10.1000/example',
  author: 'A. Researcher',
  year: 2026,
};

const skillPayload = {
  slug: 'urban-green-nbs',
  name: 'Urban green and NBS',
  description: 'Use for reviewed urban green analyses',
  content: '---\nname: Urban green and NBS\n---\n\n# Method',
  category: 'urban-green',
  tags: ['Landsat', 'NBS'],
  source,
  license: 'CC-BY-4.0',
  attribution: 'Derived from the cited open-access source.',
};

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) throw new Error(`Refusing integration with NODE_ENV=${config.NODE_ENV}`);
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE gallery_skills, gallery_rules, users, rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('public gallery and staff curation', () => {
  it('allows anonymous reads while protecting mutations with a fresh database role', async () => {
    const user = await register('gallery-user@example.com');
    const staff = await register('gallery-staff@example.com');
    await prisma.user.update({ where: { id: staff.userId }, data: { role: 'STAFF' } });

    const unauthenticated = await app.inject({ method: 'POST', url: '/v1/gallery/skills', payload: skillPayload });
    expect(unauthenticated.statusCode).toBe(401);

    const denied = await app.inject({ method: 'POST', url: '/v1/gallery/skills', headers: auth(user.token), payload: skillPayload });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('staff_role_required');

    const created = await app.inject({ method: 'POST', url: '/v1/gallery/skills', headers: auth(staff.token), payload: skillPayload });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ type: 'skill', slug: skillPayload.slug, tags: ['landsat', 'nbs'] });

    const list = await app.inject({ method: 'GET', url: '/v1/gallery/skills?q=landsat&category=urban-green' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0].content).toBeUndefined();
    expect(list.json().items[0].source).toEqual(source);

    const detail = await app.inject({ method: 'GET', url: `/v1/gallery/skills/${skillPayload.slug}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().content).toBe(skillPayload.content);

    const me = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: auth(staff.token) });
    expect(me.json().role).toBe('STAFF');
  });

  it('hides disabled content and rejects non-approved licenses', async () => {
    const staff = await register('gallery-editor@example.com');
    await prisma.user.update({ where: { id: staff.userId }, data: { role: 'ADMIN' } });

    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/gallery/skills',
      headers: auth(staff.token),
      payload: { ...skillPayload, slug: 'closed-source', license: 'All rights reserved' },
    });
    expect(invalid.statusCode).toBe(422);

    const missingProvenance = { ...skillPayload, slug: 'missing-provenance' } as Partial<typeof skillPayload>;
    delete missingProvenance.source;
    const provenanceRequired = await app.inject({ method: 'POST', url: '/v1/gallery/skills', headers: auth(staff.token), payload: missingProvenance });
    expect(provenanceRequired.statusCode).toBe(400);

    const patched = await app.inject({
      method: 'PATCH',
      url: `/v1/gallery/skills/${skillPayload.slug}`,
      headers: auth(staff.token),
      payload: { enabled: false },
    });
    expect(patched.statusCode).toBe(200);

    const hidden = await app.inject({ method: 'GET', url: `/v1/gallery/skills/${skillPayload.slug}` });
    expect(hidden.statusCode).toBe(404);
    const list = await app.inject({ method: 'GET', url: '/v1/gallery/skills' });
    expect(list.json().items).toHaveLength(0);
  });

  it('publishes rule-only fields and supports deletion', async () => {
    const staff = await register('gallery-rules@example.com');
    await prisma.user.update({ where: { id: staff.userId }, data: { role: 'STAFF' } });
    const payload = {
      ...skillPayload,
      slug: 'safe-raster-workflows',
      name: 'Safe raster workflows',
      description: 'Apply safe, reviewable raster processing constraints',
      globs: ['*.tif', '*.qgz'],
      alwaysApply: true,
    };
    delete (payload as Partial<typeof payload>).tags;

    const malformed = await app.inject({ method: 'POST', url: '/v1/gallery/rules', headers: auth(staff.token), payload });
    expect(malformed.statusCode).toBe(400);

    const created = await app.inject({
      method: 'POST',
      url: '/v1/gallery/rules',
      headers: auth(staff.token),
      payload: { ...payload, tags: ['raster', 'safety'] },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ type: 'rule', globs: ['*.tif', '*.qgz'], alwaysApply: true });

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/v1/gallery/rules/safe-raster-workflows',
      headers: auth(staff.token),
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ success: true });
  });
});
