import { isMutatingTool } from '../../core/tools.js';

export interface ChatMessageInput {
  id: string;
  sequence: number;
  role: string;
  source: string;
  model?: string;
  provider?: string;
  agentMode?: string;
  agentRunId?: string;
  requestId?: string;
  tokensIn?: number;
  tokensOut?: number;
  stopReason?: string;
  outcome?: string;
  errorCode?: string;
  latencyMs?: number;
  toolCalls?: Array<{ name: string; toolUseId?: string; outcome?: string; isMutating: boolean }>;
  content?: string;
  contentBlocks?: unknown[];
}

export function toMessageResponse(row: {
  externalId: string;
  sequence: number;
  role: string;
  source: string;
  model: string | null;
  provider: string | null;
  agentMode: string | null;
  agentRunId: string | null;
  requestId: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  stopReason: string | null;
  outcome: string | null;
  errorCode: string | null;
  latencyMs: number | null;
  toolCalls: unknown;
  content: string | null;
  contentBlocks: unknown;
  createdAt: Date;
}) {
  return {
    id: row.externalId,
    sequence: row.sequence,
    role: row.role as 'user' | 'assistant' | 'tool' | 'system',
    source: row.source as 'client' | 'gateway' | 'audit',
    model: row.model ?? undefined,
    provider: row.provider ?? undefined,
    agentMode: row.agentMode ?? undefined,
    agentRunId: row.agentRunId ?? undefined,
    requestId: row.requestId ?? undefined,
    tokensIn: row.tokensIn ?? undefined,
    tokensOut: row.tokensOut ?? undefined,
    stopReason: row.stopReason ?? undefined,
    outcome: row.outcome ?? undefined,
    errorCode: row.errorCode ?? undefined,
    latencyMs: row.latencyMs ?? undefined,
    toolCalls: Array.isArray(row.toolCalls) ? (row.toolCalls as Array<{
      name: string;
      toolUseId?: string;
      outcome?: 'requested' | 'ok' | 'error' | 'denied';
      isMutating: boolean;
    }>) : undefined,
    content: row.content ?? undefined,
    contentBlocks: Array.isArray(row.contentBlocks) ? row.contentBlocks : undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

export function extractToolCallsFromRaw(raw: unknown): Array<{ name: string; toolUseId?: string; outcome?: string; isMutating: boolean }> {
  if (!raw || typeof raw !== 'object') return [];
  const record = raw as Record<string, unknown>;
  const content = Array.isArray(record.content) ? record.content : [];
  return content
    .filter((block) => block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use')
    .map((block) => {
      const item = block as Record<string, unknown>;
      const name = typeof item.name === 'string' ? item.name : 'unknown';
      const toolUseId = typeof item.id === 'string' ? item.id : undefined;
      return { name, toolUseId, outcome: 'requested' as const, isMutating: isMutatingTool(name) };
    });
}

export function contentText(content: string | unknown[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const record = block as Record<string, unknown>;
      if (typeof record.text === 'string') return record.text;
      return '';
    })
    .join('');
}

// Rebuild tool calls from a whitelist of fields: schema validation alone must not
// be the only barrier between client-supplied JSON and the persisted store.
export function sanitizeToolCalls(toolCalls: NonNullable<ChatMessageInput['toolCalls']>) {
  return toolCalls.map((call) => ({
    name: call.name,
    toolUseId: call.toolUseId,
    outcome: call.outcome,
    isMutating: call.isMutating,
  }));
}
