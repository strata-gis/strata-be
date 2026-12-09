import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createFeedbackService } from '../../src/modules/feedback/feedback.service.js';
import { createPassthroughOptimizer } from '../../src/modules/feedback/feedback.optimize.js';

let app: FastifyInstance;
let prisma: Database;
const github = { createIssue: vi.fn(async () => ({ ok: true as const, url: 'https://github.com/strata-gis/strata-fe/issues/9' })) };
const frasma = { createTask: vi.fn(async () => ({ ok: true as const })) };

const valid = {
  email: 'beta@example.com',
  title: 'Gallery vuota',
  description: 'Dopo il login la gallery non mostra nessun progetto.',
};

beforeAll(async () => {
  const config = createConfig();
  if (!config.isTest) {
    throw new Error(`Refusing to run integration tests with NODE_ENV=${config.NODE_ENV} (expected test)`);
  }
  prisma = createPrisma(config.DATABASE_URL);
  app = await createApp({
    config,
    prisma,
    feedbackService: createFeedbackService({ optimize: createPassthroughOptimizer(), github, frasma }),
  });
  await prisma.$executeRawUnsafe('TRUNCATE TABLE rate_limit_buckets CASCADE');
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('POST /v1/feedback', () => {
  it('documents the public route without bearer auth', async () => {
    const docs = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(docs.statusCode).toBe(200);
    const post = docs.json().paths['/v1/feedback'].post;
    expect(post.security).toBeUndefined();
    expect(post.responses['200']).toBeDefined();
  });

  it('accepts unauthenticated feedback with a contact email', async () => {
    github.createIssue.mockClear();
    frasma.createTask.mockClear();
    const res = await app.inject({ method: 'POST', url: '/v1/feedback', payload: valid });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(github.createIssue).toHaveBeenCalledOnce();
    expect(frasma.createTask).toHaveBeenCalledOnce();
    expect(github.createIssue.mock.calls[0]?.[0].title).toMatch(/^\[Feedback\]/);
    expect(github.createIssue.mock.calls[0]?.[0].body).toContain('beta@example.com');
    expect(github.createIssue.mock.calls[0]?.[0].body).toContain('Origine: scrivici');
  });

  it('labels first-trial feedback from the guide', async () => {
    github.createIssue.mockClear();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/feedback',
      payload: { ...valid, source: 'first-trial', title: 'Prima prova' },
    });
    expect(res.statusCode).toBe(200);
    expect(github.createIssue.mock.calls[0]?.[0].title).toBe('[Prima prova] Prima prova');
    expect(github.createIssue.mock.calls[0]?.[0].body).toContain('Origine: first-trial');
  });

  it('rejects a missing or invalid email', async () => {
    const missing = await app.inject({ method: 'POST', url: '/v1/feedback', payload: { title: valid.title, description: valid.description } });
    expect(missing.statusCode).toBe(400);
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/feedback',
      payload: { ...valid, email: 'not-an-email' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('ignores honeypot submissions without writing destinations', async () => {
    github.createIssue.mockClear();
    frasma.createTask.mockClear();
    const res = await app.inject({ method: 'POST', url: '/v1/feedback', payload: { ...valid, website: 'https://spam.test' } });
    expect(res.statusCode).toBe(204);
    expect(github.createIssue).not.toHaveBeenCalled();
    expect(frasma.createTask).not.toHaveBeenCalled();
  });
});
