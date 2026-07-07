export interface OpenRouterModelInfo {
  id: string;
  name: string;
  contextLength: number;
  promptUsdPerMTok: number;
  completionUsdPerMTok: number;
  supportsTools: boolean;
}

interface OpenRouterModelsResponse {
  data?: Array<{
    id?: string;
    name?: string;
    context_length?: number;
    supported_parameters?: string[];
    pricing?: { prompt?: string; completion?: string };
  }>;
}

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models?supported_parameters=tools';

/**
 * Parses the OpenRouter `/models` payload. Pricing arrives as USD-per-token strings (e.g.
 * "0.000003"); this mirrors the conversion done by the desktop client's
 * QgsAiOpenRouterModelCatalog::parseModelsJson (strata/src/app/ai/qgsaiopenroutermodelcatalog.cpp).
 */
export function parseOpenRouterModels(body: unknown): OpenRouterModelInfo[] {
  const data = (body as OpenRouterModelsResponse)?.data ?? [];
  const models: OpenRouterModelInfo[] = [];
  for (const item of data) {
    if (!item.id) continue;
    const supportsTools = !item.supported_parameters || item.supported_parameters.includes('tools');
    models.push({
      id: item.id,
      name: item.name ?? item.id,
      contextLength: item.context_length ?? 0,
      promptUsdPerMTok: Number(item.pricing?.prompt ?? 0) * 1_000_000,
      completionUsdPerMTok: Number(item.pricing?.completion ?? 0) * 1_000_000,
      supportsTools,
    });
  }
  return models;
}

/** Fetches the live OpenRouter model catalog. No API key required — this endpoint is public. */
export async function fetchOpenRouterModels(): Promise<OpenRouterModelInfo[]> {
  const response = await fetch(OPENROUTER_MODELS_URL);
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`OpenRouter models fetch failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  return parseOpenRouterModels(await response.json());
}
