import { isDiscoveryWorkflow } from './playbooks.js';
import type { DiscoveryBrief, IntentCompleter } from './discovery.intent.js';

function asBriefPatch(value: unknown): Partial<DiscoveryBrief> | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const bbox = Array.isArray(record.bbox) && record.bbox.length === 4 && record.bbox.every((item) => typeof item === 'number')
    ? record.bbox as [number, number, number, number]
    : undefined;
  const workflow = typeof record.workflow === 'string' && isDiscoveryWorkflow(record.workflow)
    ? record.workflow
    : undefined;
  return {
    comune: typeof record.comune === 'string' ? record.comune : undefined,
    territory: typeof record.territory === 'string' ? record.territory : undefined,
    workflow,
    bbox,
  };
}

export function createOpenRouterIntentCompleter(apiKey: string): IntentCompleter {
  return {
    async complete(input) {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'google/gemini-3.5-flash',
          response_format: { type: 'json_object' },
          max_tokens: 256,
          messages: [
            {
              role: 'system',
              content: 'Reply with JSON only: comune, territory, workflow (inquadramento|verde_urbano|vincoli|fotovoltaico|forestale), optional bbox [minX,minY,maxX,maxY].',
            },
            { role: 'user', content: input.intent },
          ],
        }),
      });
      if (!response.ok) return null;
      const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      const raw = payload.choices?.[0]?.message?.content;
      if (!raw) return null;
      try {
        return asBriefPatch(JSON.parse(raw));
      } catch {
        return null;
      }
    },
  };
}
