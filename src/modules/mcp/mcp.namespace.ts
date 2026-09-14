export function namespacedMcpTool(serverSlug: string, toolName: string): string {
  return `mcp__${serverSlug}__${toolName}`;
}

export function parseMcpToolName(name: string): { server: string; tool: string } | undefined {
  const match = /^mcp__([a-z0-9-]+)__(.+)$/.exec(name);
  if (!match?.[1] || !match[2]) return undefined;
  return { server: match[1], tool: match[2] };
}
