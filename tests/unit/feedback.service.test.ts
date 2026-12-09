import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { formatFeedbackBody, githubIssueTitle } from '../../src/modules/feedback/feedback.format.js';
import { createOpenRouterFeedbackOptimizer, createPassthroughOptimizer } from '../../src/modules/feedback/feedback.optimize.js';
import { createFeedbackService } from '../../src/modules/feedback/feedback.service.js';

const original = { title: 'Login lento', description: 'Dopo il login la gallery resta vuota per dieci secondi.' };

describe('feedback.format', () => {
  it('prefixes GitHub titles once', () => {
    expect(githubIssueTitle('Login lento')).toBe('[Feedback] Login lento');
    expect(githubIssueTitle('[Feedback] Già prefissato')).toBe('[Feedback] Già prefissato');
    expect(githubIssueTitle('Prima prova', 'first-trial')).toBe('[Prima prova] Prima prova');
  });

  it('keeps contact email and original copy out of the optimized section', () => {
    const body = formatFeedbackBody({
      email: 'user@example.com',
      original,
      optimized: { title: 'Gallery vuota dopo login', description: '### Contesto\nLa gallery non carica.' },
      githubUrl: 'https://github.com/strata-gis/strata-fe/issues/12',
    });
    expect(body).toContain('user@example.com');
    expect(body).toContain('Origine: scrivici');
    expect(body).toContain('### Contesto');
    expect(body).toContain('Dopo il login la gallery resta vuota');
    expect(body).toContain('https://github.com/strata-gis/strata-fe/issues/12');
  });
});

describe('feedback.optimize', () => {
  it('falls back to the original copy when OpenRouter fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502 })));
    const optimize = createOpenRouterFeedbackOptimizer('sk-or-test');
    await expect(optimize(original)).resolves.toEqual(original);
    vi.unstubAllGlobals();
  });

  it('parses a JSON completion and ignores markdown fences', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '```json\n{"title":"Gallery vuota dopo login","description":"Contesto: la gallery non carica dopo l accesso."}\n```' } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const optimize = createOpenRouterFeedbackOptimizer('sk-or-test');
    await expect(optimize(original)).resolves.toEqual({
      title: 'Gallery vuota dopo login',
      description: 'Contesto: la gallery non carica dopo l accesso.',
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).messages[1].content).not.toContain('user@');
    vi.unstubAllGlobals();
  });
});

describe('feedback.service', () => {
  const input = { email: 'user@example.com', ...original };

  it('still publishes when the optimizer throws', async () => {
    const github = { createIssue: vi.fn(async () => ({ ok: true as const, url: 'https://github.com/x/y/issues/1' })) };
    const frasma = { createTask: vi.fn(async () => ({ ok: true as const })) };
    const service = createFeedbackService({
      optimize: async () => { throw new Error('llm down'); },
      github,
      frasma,
    });
    await expect(service.submit(input)).resolves.toEqual({ ok: true });
    expect(github.createIssue).toHaveBeenCalledOnce();
    expect(frasma.createTask).toHaveBeenCalledOnce();
    expect(github.createIssue.mock.calls[0]?.[0].body).toContain('user@example.com');
    expect(frasma.createTask.mock.calls[0]?.[0].description).toContain('https://github.com/x/y/issues/1');
  });

  it('succeeds when only GitHub writes', async () => {
    const service = createFeedbackService({
      optimize: createPassthroughOptimizer(),
      github: { createIssue: async () => ({ ok: true, url: 'https://github.com/x/y/issues/1' }) },
      frasma: { createTask: async () => ({ ok: false }) },
    });
    await expect(service.submit(input)).resolves.toEqual({ ok: true });
  });

  it('labels first-trial feedback in the issue title and body', async () => {
    const github = { createIssue: vi.fn(async () => ({ ok: true as const, url: 'https://github.com/x/y/issues/2' })) };
    const frasma = { createTask: vi.fn(async () => ({ ok: true as const })) };
    const service = createFeedbackService({
      optimize: createPassthroughOptimizer(),
      github,
      frasma,
    });
    await expect(service.submit({ ...input, source: 'first-trial' })).resolves.toEqual({ ok: true });
    expect(github.createIssue.mock.calls[0]?.[0].title).toBe('[Prima prova] Login lento');
    expect(github.createIssue.mock.calls[0]?.[0].body).toContain('Origine: first-trial');
    expect(frasma.createTask.mock.calls[0]?.[0].description).toContain('Origine: first-trial');
  });

  it('returns 502 when both destinations fail', async () => {
    const service = createFeedbackService({
      optimize: createPassthroughOptimizer(),
      github: { createIssue: async () => ({ ok: false }) },
      frasma: { createTask: async () => ({ ok: false }) },
    });
    await expect(service.submit(input)).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 502 && error.code === 'feedback_publish_failed',
    );
  });
});
