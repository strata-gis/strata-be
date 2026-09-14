import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { badGateway } from '../../core/errors.js';
import type { McpExecutor, McpToolDefinition } from './mcp.types.js';

export function createHttpMcpExecutor(url: string): McpExecutor {
  async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ name: 'strata-be', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url));
    try {
      await client.connect(transport);
      return await run(client);
    } catch (error) {
      throw badGateway(`MCP HTTP server failed: ${(error as Error).message}`, 'mcp_upstream_failed');
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  return {
    async listTools() {
      return withClient(async (client) => {
        const listed = await client.listTools();
        return listed.tools.map((tool): McpToolDefinition => ({
          name: tool.name,
          description: tool.description ?? '',
          inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        }));
      });
    },
    async callTool(name, args) {
      return withClient(async (client) => {
        const result = await client.callTool({ name, arguments: args });
        return result;
      });
    },
  };
}
