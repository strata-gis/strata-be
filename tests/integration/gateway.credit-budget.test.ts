import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma } from '../../src/core/prisma.js';

const config = createConfig();
if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('/strata_test')) throw new Error('Dedicated test database required');
const prisma = createPrisma(config.DATABASE_URL);
const calls: { model: string; maxTokens?: number; fallbackModels?: string[] }[] = [];
const app = await createApp({ config, prisma, gatewayProviderAdapter: {
  async complete(input) { calls.push(input); return { text: 'Budgeted answer', provider: 'fixture', model: input.model, usage: { input_tokens: 1, output_tokens: 1 } }; },
  async *stream(input) { calls.push(input); yield { text: 'Budgeted answer', provider: 'fixture', model: input.model, usage: { input_tokens: 1, output_tokens: 1 } }; },
} });
let token = ''; let accountId = '';
let originalPrices: { modelId: string; creditsPerInput: number; creditsPerOutput: number }[] = [];
beforeAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, audit_events, rate_limit_buckets CASCADE');
  const signup = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: 'budget@example.test', password: 'synthetic-budget-password' } });
  expect(signup.statusCode).toBe(201);
  const account = await prisma.account.findFirstOrThrow({ where: { user: { email: 'budget@example.test' } } });
  accountId = account.id;
  await prisma.account.update({ where: { id: accountId }, data: { tier: 'ENTERPRISE' } });
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'budget@example.test', password: 'synthetic-budget-password' } });
  token = login.json().accessToken;
  originalPrices = await prisma.modelPrice.findMany({ where: { modelId: { in: ['anthropic/claude-opus-4.7', 'anthropic/claude-sonnet-4.6'] } }, select: { modelId: true, creditsPerInput: true, creditsPerOutput: true } });
  await prisma.modelPrice.update({ where: { modelId: 'anthropic/claude-opus-4.7' }, data: { creditsPerInput: 15, creditsPerOutput: 75 } });
  await prisma.modelPrice.update({ where: { modelId: 'anthropic/claude-sonnet-4.6' }, data: { creditsPerInput: 4, creditsPerOutput: 18 } });
});
afterAll(async () => {
  for (const { modelId, ...price } of originalPrices) await prisma.modelPrice.update({ where: { modelId }, data: price });
  await app.close(); await prisma.$disconnect();
});
const request = (stream: boolean, model = 'managed-plan', max_tokens = 32768) => app.inject({ method: 'POST', url: '/ai/messages',
  headers: { authorization: `Bearer ${token}` }, payload: { model, max_tokens, stream, persist: false, messages: [{ role: 'user', content: 'Hello' }] } });

describe('managed credit budget with real database', () => {
  it.each([false, true])('uses remaining credits for the same model (stream=%s)', async (stream) => {
    await prisma.creditBalance.update({ where: { accountId }, data: { available: 2400, held: 0 } });
    const before = calls.length;
    const response = await request(stream);
    expect(response.statusCode, response.body).toBe(200);
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)?.model).toBe('anthropic/claude-sonnet-4.6');
    expect(calls.at(-1)?.maxTokens).toBeGreaterThan(1024);
    expect(calls.at(-1)?.maxTokens).toBeLessThan(32768);
    const balance = await prisma.creditBalance.findUniqueOrThrow({ where: { accountId } });
    expect(balance.available).toBe(2399);
    expect(balance.held).toBe(0);
  });
  it('does not reserve for a more expensive fallback when Standard is selected', async () => {
    await prisma.creditBalance.update({ where: { accountId }, data: { available: 400, held: 0 } });
    const response = await request(false, 'anthropic/claude-sonnet-4.6', 16384);
    expect(response.statusCode, response.body).toBe(200);
    expect(calls.at(-1)?.maxTokens).toBe(16384);
    expect(calls.at(-1)?.fallbackModels).not.toContain('anthropic/claude-opus-4.7');
    expect(calls.at(-1)?.model).toBe('anthropic/claude-sonnet-4.6');
  });
  it.each([false, true])('rejects insufficient minimum budget before dispatch (stream=%s)', async (stream) => {
    await prisma.creditBalance.update({ where: { accountId }, data: { available: 10, held: 0 } });
    const before = calls.length;
    const response = await request(stream);
    expect(response.statusCode).toBe(402);
    expect(response.json()).toMatchObject({ error: 'insufficient_credits', details: { availableCredits: 10 } });
    expect(response.json().details.requiredCredits).toBeGreaterThan(10);
    expect(response.json().message).not.toContain('exhausted');
    expect(calls).toHaveLength(before);
    expect(await prisma.creditHold.count({ where: { accountId, status: 'OPEN' } })).toBe(0);
    expect((await prisma.creditBalance.findUniqueOrThrow({ where: { accountId } })).available).toBe(10);
  });
});
