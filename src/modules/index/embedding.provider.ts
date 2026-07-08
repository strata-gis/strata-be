import type { AppConfig } from '../../core/config.js';

export interface EmbeddingInput {
  texts: string[];
  role: 'query' | 'passage';
}

export interface EmbeddingResult {
  providerId: string;
  model: string;
  dimension: number;
  embeddings: number[][];
}

export interface EmbeddingProvider {
  embed(input: EmbeddingInput): Promise<EmbeddingResult>;
}

function tokenHash(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalize(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)) || 1;
  return values.map((value) => Number((value / norm).toFixed(6)));
}

function localVector(text: string, dimension: number, role: 'query' | 'passage'): number[] {
  const vector = Array.from({ length: dimension }, () => 0);
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tokens = normalized.length > 0 ? normalized.split(/\s+/u) : ['empty'];
  for (const token of tokens) {
    const hash = tokenHash(`${role}:${token}`);
    vector[hash % dimension]! += 1;
    vector[(hash >>> 8) % dimension]! += 0.5;
    vector[(hash >>> 16) % dimension]! -= 0.25;
  }
  return normalize(vector);
}

async function openAiEmbeddings(config: AppConfig, input: EmbeddingInput): Promise<EmbeddingResult> {
  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.EMBEDDINGS_MODEL,
      input: input.texts,
      dimensions: config.EMBEDDINGS_DIMENSION,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`openai embeddings failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  const data = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
  return {
    providerId: 'strata-cloud',
    model: config.EMBEDDINGS_MODEL,
    dimension: config.EMBEDDINGS_DIMENSION,
    embeddings: (data.data ?? []).map((item) => item.embedding ?? []),
  };
}

async function openRouterEmbeddings(config: AppConfig, input: EmbeddingInput): Promise<EmbeddingResult> {
  const response = await fetch('https://openrouter.ai/api/v1/embeddings', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.EMBEDDINGS_MODEL,
      input: input.texts,
      dimensions: config.EMBEDDINGS_DIMENSION,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`openrouter embeddings failed with ${response.status}: ${body.slice(0, 500)}`);
  }
  const data = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
  return {
    providerId: 'strata-cloud',
    model: config.EMBEDDINGS_MODEL,
    dimension: config.EMBEDDINGS_DIMENSION,
    embeddings: (data.data ?? []).map((item) => item.embedding ?? []),
  };
}

export function createEmbeddingProvider(config: AppConfig): EmbeddingProvider {
  return {
    async embed(input) {
      if (config.EMBEDDINGS_PROVIDER === 'openai') {
        return openAiEmbeddings(config, input);
      }
      if (config.EMBEDDINGS_PROVIDER === 'openrouter') {
        return openRouterEmbeddings(config, input);
      }
      return {
        providerId: 'strata-cloud',
        model: 'strata-embedding-384',
        dimension: config.EMBEDDINGS_DIMENSION,
        embeddings: input.texts.map((text) => localVector(text, config.EMBEDDINGS_DIMENSION, input.role)),
      };
    },
  };
}
