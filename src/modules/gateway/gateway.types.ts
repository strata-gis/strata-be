import type { ProviderCompletion, ProviderContentBlock, ProviderStreamEvent } from './gateway.providers.js';

export interface GatewayInput {
  model: string;
  stream: boolean;
  system?: string;
  messages: Array<{ role: string; content: string | ProviderContentBlock[] }>;
  tools?: unknown[];
  max_tokens?: number;
  agent_mode?: string;
  agentMode?: string;
  agentRunId?: string;
  agentClientSessionId?: string;
  workspaceId?: string;
  sessionId?: string;
  session_id?: string;
  persist?: boolean;
}

export interface GatewayResult {
  requestId: string;
  text: string;
  /** Model actually served upstream (may be a managed fallback). */
  model: string;
  usage: { input_tokens: number; output_tokens: number };
  raw?: unknown;
  /** Settles the call and resolves to the credits it cost. */
  settle: () => Promise<number>;
  release: () => Promise<void>;
}

export interface GatewayStreamResult {
  fail: (error: unknown, partial?: ProviderCompletion) => Promise<void>;
  requestId: string;
  stream: AsyncIterable<ProviderStreamEvent>;
  settle: (completion: ProviderCompletion) => Promise<void>;
  release: () => Promise<void>;
}
