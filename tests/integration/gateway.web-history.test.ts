import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createConfig } from '../../src/core/config.js';
import { createPrisma } from '../../src/core/prisma.js';
import type { ProviderMessage } from '../../src/modules/gateway/gateway.openai-format.js';

const config = createConfig();
if (!config.isTest || !new URL(config.DATABASE_URL).pathname.endsWith('/strata_test')) throw new Error('Dedicated test database required');
const prisma = createPrisma(config.DATABASE_URL);
let calls = 0;
const app = await createApp({ config, prisma, gatewayProviderAdapter: {
  async complete({ model }) { calls++; return { text: 'Continue with verified public text', provider: 'fixture', model, usage: { input_tokens: 1, output_tokens: 1 } }; },
  async *stream({ model }) { calls++; yield { text: 'Continue with verified public text', provider: 'fixture', model, usage: { input_tokens: 1, output_tokens: 1 } }; },
} });
let token = '';
beforeAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, events, audit_events, rate_limit_buckets CASCADE');
  const response = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: 'web-history@example.test', password: 'synthetic-test-161-password' } });
  expect(response.statusCode).toBe(201);
  token = response.json().accessToken;
});
afterAll(async () => { await app.close(); await prisma.$disconnect(); });

describe('web history continuation with real database accounting', () => {
  it.each([false, true])('continues three completed web rounds (stream=%s)', async (stream) => {
    const messages: ProviderMessage[] = [{ role: 'user', content: 'Summarize public sources' }];
    for (let round = 0; round < 3; round++) {
      const id = `fetch_${round}`;
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id, name: 'web_fetch', input: { url: `https://example.org/page-${round}` } }] });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ url: `https://example.org/page-${round}`, content: 'Public source text' }) }] });
      const response = await app.inject({ method: 'POST', url: '/ai/messages', headers: { authorization: `Bearer ${token}` }, payload: { model: 'managed-plan', stream, persist: false, messages } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain('Continue with verified public text');
    }
  });
  it('blocks actual remote media without invoking the provider or changing balance', async () => {
    const balance = () => app.inject({ method: 'GET', url: '/v1/credits/balance', headers: { authorization: `Bearer ${token}` } });
    const before = (await balance()).json(); const count = calls;
    const response = await app.inject({ method: 'POST', url: '/ai/messages', headers: { authorization: `Bearer ${token}` }, payload: { model: 'managed-plan', stream: false, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://example.org/image.png' } }] }] } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('remote_content_not_allowed');
    expect(calls).toBe(count);
    expect((await balance()).json()).toEqual(before);
  });
});
