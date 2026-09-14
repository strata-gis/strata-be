import type { AppConfig } from '../../core/config.js';
import type { GithubIssueClient, GithubIssueDraft, FeedbackPublishResult } from './feedback.types.js';

const GITHUB_API = 'https://api.github.com';
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseRepo(fullName: string): { owner: string; repo: string } | null {
  const trimmed = fullName.trim();
  if (!REPO_NAME.test(trimmed)) return null;
  const [owner, repo] = trimmed.split('/');
  return owner && repo ? { owner, repo } : null;
}

async function postIssue(
  token: string,
  owner: string,
  repo: string,
  draft: GithubIssueDraft,
  withLabel: boolean,
): Promise<Response> {
  return fetch(`${GITHUB_API}/repos/${owner}/${repo}/issues`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'strata-be-feedback',
    },
    body: JSON.stringify({
      title: draft.title,
      body: draft.body,
      ...(withLabel ? { labels: ['feedback'] } : {}),
    }),
  });
}

function readIssueUrl(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const url = (payload as { html_url?: unknown }).html_url;
  return typeof url === 'string' && url.length > 0 ? url : undefined;
}

export function createLocalGithubIssueClient(): GithubIssueClient {
  return {
    async createIssue() {
      return { ok: true, url: 'https://github.com/local-test/strata-fe/issues/1' };
    },
  };
}

export function createGithubIssueClient(
  config: Pick<AppConfig, 'GITHUB_FEEDBACK_TOKEN' | 'GITHUB_FEEDBACK_REPO' | 'isTest'>,
): GithubIssueClient {
  const token = config.GITHUB_FEEDBACK_TOKEN?.trim();
  const parsed = parseRepo(config.GITHUB_FEEDBACK_REPO);
  if (!token || !parsed) {
    return config.isTest ? createLocalGithubIssueClient() : { async createIssue() { return { ok: false }; } };
  }
  return {
    async createIssue(draft): Promise<FeedbackPublishResult> {
      const labeled = await postIssue(token, parsed.owner, parsed.repo, draft, true);
      const response = labeled.status === 422
        ? await postIssue(token, parsed.owner, parsed.repo, draft, false)
        : labeled;
      if (!response.ok) return { ok: false };
      return { ok: true, url: readIssueUrl(await response.json().catch(() => null)) };
    },
  };
}
