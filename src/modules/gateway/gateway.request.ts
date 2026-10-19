import type { ManagedModelRoute } from './gateway.model-routing.js';
import type { GatewayInput } from './gateway.service.js';

export const INPUT_TOKEN_HOLD_CAP = 128_000;

function toolName(tool: unknown): string | null {
  if (!tool || typeof tool !== 'object') return null;
  const record = tool as Record<string, unknown>;
  if (typeof record.name === 'string') return record.name;
  if (typeof record.toolName === 'string') return record.toolName;
  if (record.function && typeof record.function === 'object') {
    const fn = record.function as Record<string, unknown>;
    if (typeof fn.name === 'string') return fn.name;
  }
  return null;
}

export function requestedTools(tools: unknown[] | undefined): string[] {
  return [...new Set((tools ?? []).map(toolName).filter((name): name is string => Boolean(name)))];
}

export function estimateGatewayInputTokens(input: Pick<GatewayInput, 'system' | 'messages' | 'tools'>): number {
  const bytes = Buffer.byteLength(JSON.stringify({ system: input.system, messages: input.messages, tools: input.tools }), 'utf8');
  return Math.max(1, Math.ceil(bytes / 4) + 512);
}

export function applyManagedLimits(input: GatewayInput, route: ManagedModelRoute): GatewayInput {
  const requested = input.max_tokens ?? 1024;
  return { ...input, max_tokens: Math.min(requested, route.maxOutputTokens) };
}
