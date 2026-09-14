import type { AppConfig } from '../../core/config.js';
import type { FeedbackPublishResult, FrasmaTaskClient, FrasmaTaskDraft } from './feedback.types.js';

function apiRoot(url: string): string {
  return url.replace(/\/+$/, '');
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => null);
}

async function login(baseUrl: string, email: string, password: string): Promise<string | null> {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) return null;
  const payload = await readJson(response);
  if (!payload || typeof payload !== 'object') return null;
  const token = (payload as { accessToken?: unknown }).accessToken;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

export function createLocalFrasmaTaskClient(): FrasmaTaskClient {
  return {
    async createTask() {
      return { ok: true };
    },
  };
}

export function createFrasmaTaskClient(
  config: Pick<AppConfig, 'FRASMA_API_URL' | 'FRASMA_EMAIL' | 'FRASMA_PASSWORD' | 'FRASMA_PROJECT_ID' | 'isTest'>,
): FrasmaTaskClient {
  const baseUrl = apiRoot(config.FRASMA_API_URL);
  const email = config.FRASMA_EMAIL?.trim();
  const password = config.FRASMA_PASSWORD;
  const projectId = config.FRASMA_PROJECT_ID.trim();
  if (!baseUrl || !email || !password || !projectId) {
    return config.isTest ? createLocalFrasmaTaskClient() : { async createTask() { return { ok: false }; } };
  }
  return {
    async createTask(draft: FrasmaTaskDraft): Promise<FeedbackPublishResult> {
      const accessToken = await login(baseUrl, email, password);
      if (!accessToken) return { ok: false };
      const response = await fetch(`${baseUrl}/projects/${encodeURIComponent(projectId)}/tasks`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          workKind: 'INTERNAL',
          visibility: 'INTERNAL',
          priority: 'MEDIUM',
        }),
      });
      if (!response.ok) return { ok: false };
      const payload = await readJson(response);
      const taskId = payload && typeof payload === 'object' ? (payload as { taskId?: unknown }).taskId : null;
      return typeof taskId === 'string' && taskId.length > 0 ? { ok: true } : { ok: false };
    },
  };
}
