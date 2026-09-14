import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGithubIssueClient } from '../../src/modules/feedback/github.client.js';
import { createFrasmaTaskClient } from '../../src/modules/feedback/frasma.client.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('github.client', () => {
  it('retries without the feedback label when GitHub returns 422', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { labels?: string[] };
      if (body.labels) return new Response('missing label', { status: 422 });
      return new Response(JSON.stringify({ html_url: 'https://github.com/strata-gis/strata-fe/issues/3' }), { status: 201 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = createGithubIssueClient({
      GITHUB_FEEDBACK_TOKEN: 'ghp_test',
      GITHUB_FEEDBACK_REPO: 'strata-gis/strata-fe',
      isTest: false,
    });
    await expect(client.createIssue({ title: '[Feedback] X', body: 'hello' })).resolves.toEqual({
      ok: true,
      url: 'https://github.com/strata-gis/strata-fe/issues/3',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not call the network when the token is missing outside tests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = createGithubIssueClient({
      GITHUB_FEEDBACK_REPO: 'strata-gis/strata-fe',
      isTest: false,
    });
    await expect(client.createIssue({ title: 'x', body: 'y' })).resolves.toEqual({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('frasma.client', () => {
  it('logs in then creates an INTERNAL task', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'r', expiresInSeconds: 900, user: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ taskId: 'task_1', version: 1 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = createFrasmaTaskClient({
      FRASMA_API_URL: 'https://frasma.example',
      FRASMA_EMAIL: 'owner@example.com',
      FRASMA_PASSWORD: 'secret',
      FRASMA_PROJECT_ID: 'cmt8oxgmo000ds601wb7y87yc',
      isTest: false,
    });
    await expect(client.createTask({ title: '[Feedback] X', description: 'body' })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://frasma.example/projects/cmt8oxgmo000ds601wb7y87yc/tasks');
    expect(JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit).body))).toMatchObject({
      workKind: 'INTERNAL',
      visibility: 'INTERNAL',
      priority: 'MEDIUM',
    });
  });
});
