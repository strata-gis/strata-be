import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';

let app: FastifyInstance;
let prisma: Database;
const url = '/v1/survey';
const answers = { channel: 'web', period: '30to89', stage: 'completed', usage: 'one', barrier: 'skip' };

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('/strata_test')) {
    throw new Error('Isolated test database required');
  }
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({ config, prisma });
  await prisma.surveyCount.deleteMany();
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('voluntary survey', () => {
  it('documents the endpoint without an account requirement', async () => {
    const post = (await app.inject({ method: 'GET', url: '/docs/json' })).json().paths[url].post;
    expect(post.security).toBeUndefined();
    expect(post.responses[200]).toBeDefined();
  });

  it('drops nothing silently and only accepts coherent fixed-choice JSON', async () => {
    for (const payload of [
      {}, { ...answers, email: 'test@example.org' }, { ...answers, usage: ['one'] },
      { ...answers, stage: 'downloaded' }, { ...answers, barrier: 'free text' },
      { ...answers, channel: 'tracking' },
    ]) {
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
    }
    expect(await prisma.surveyCount.count()).toBe(0);
  });

  it('counts concurrent responses in one weekly bucket per channel without per-client rate keys', async () => {
    const send = (channel: string) => app.inject({ method: 'POST', url, payload: { ...answers, channel } });
    const results = await Promise.all(['desktop', 'web', 'web', 'web'].map(send));
    for (const response of results) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    const rows = await prisma.surveyCount.findMany({ orderBy: { channel: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows.map(r => r.count)).toEqual([1, 3]);
    const week = rows[0]!.week;
    expect(week.getUTCDay()).toBe(1);
    expect(rows[1]).toEqual({ ...answers, week, count: 3, createdAt: week, updatedAt: week });
    expect(await prisma.rateLimitBucket.count({ where: { key: { startsWith: url } } })).toBe(0);
  });
});
