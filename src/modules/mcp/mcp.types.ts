import type { UserContext } from '../auth/auth.types.js';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Overrides the flat `mcp_call` price; 0 means the tool bills elsewhere (e.g. an agent job hold). */
  credits?: number;
}

/** Request context forwarded to builtin executors that act on behalf of the user. */
export interface McpCallContext {
  user: UserContext;
  idempotencyKey?: string;
  agentMode?: string;
  agentRunId?: string;
  agentClientSessionId?: string;
  workspaceId?: string;
  chatSessionId?: string;
}

export interface McpExecutor {
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>, ctx?: McpCallContext): Promise<unknown>;
}

export interface McpPolicyTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutating: boolean;
  serverId: string;
  enabled: boolean;
}
