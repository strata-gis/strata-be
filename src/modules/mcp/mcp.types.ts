export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpExecutor {
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface McpPolicyTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutating: boolean;
  serverId: string;
  enabled: boolean;
}
