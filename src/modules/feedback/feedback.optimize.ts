import type { AppConfig } from '../../core/config.js';
import type { FeedbackCopy } from './feedback.format.js';

export type FeedbackOptimize = (input: FeedbackCopy) => Promise<FeedbackCopy>;

const SYSTEM_PROMPT = [
  'You rewrite public product feedback into a clear GitHub issue in Italian.',
  'Reply with JSON only: { "title": string, "description": string }.',
  'title: max 80 characters, no "[Feedback]" prefix, names the area and outcome.',
  'description: markdown with Contesto, Comportamento atteso, Criterio di accettazione.',
  'Keep the reporter meaning. Do not invent facts. Do not include any email or contact.',
].join(' ');

function parseOptimized(raw: string): FeedbackCopy | null {
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(stripped) as { title?: unknown; description?: unknown };
    if (typeof parsed.title !== 'string' || typeof parsed.description !== 'string') return null;
    const title = parsed.title.trim().slice(0, 120);
    const description = parsed.description.trim().slice(0, 4000);
    if (title.length < 3 || description.length < 10) return null;
    return { title, description };
  } catch {
    return null;
  }
}

export function createPassthroughOptimizer(): FeedbackOptimize {
  return async (input) => ({ title: input.title.trim(), description: input.description.trim() });
}

export function createOpenRouterFeedbackOptimizer(apiKey: string): FeedbackOptimize {
  return async (input) => {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'google/gemini-3.5-flash',
        response_format: { type: 'json_object' },
        max_tokens: 700,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Titolo:\n${input.title}\n\nDescrizione:\n${input.description}` },
        ],
      }),
    });
    if (!response.ok) return input;
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return parseOptimized(payload.choices?.[0]?.message?.content ?? '') ?? input;
  };
}

export function createFeedbackOptimizer(config: Pick<AppConfig, 'OPENROUTER_API_KEY'>): FeedbackOptimize {
  return config.OPENROUTER_API_KEY
    ? createOpenRouterFeedbackOptimizer(config.OPENROUTER_API_KEY)
    : createPassthroughOptimizer();
}
