import { randomUUID } from 'node:crypto';
import { badGateway, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { isMutatingTool } from '../../core/tools.js';
import { wrapUntrusted } from '../../core/untrusted.js';
import type { UserContext } from '../auth/auth.types.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import { builtinExecutor } from './mcp.builtins.js';
import { createHttpMcpExecutor } from './mcp.http.js';
import { createMcpIdempotency } from './mcp.idempotency.js';
import { namespacedMcpTool, parseMcpToolName } from './mcp.namespace.js';
import type { McpRepository } from './mcp.repository.js';
import { scanMcpDescription } from './mcp.scan.js';
import type { McpExecutor, McpPolicyTool, McpToolDefinition } from './mcp.types.js';

const DEFAULT_MCP_CREDITS = 1;
const TOOL_CACHE_MS = 5 * 60_000;

export const CURATED_MCP_SERVERS = [
  {
    slug: 'nominatim',
    name: 'Nominatim',
    description: 'OpenStreetMap Nominatim geocoding (read-only).',
    url: 'builtin:nominatim',
    transport: 'builtin' as const,
    versionPin: '1.0.0',
    mutating: false,
    enabled: true,
    scanStatus: 'passed' as const,
  },
  {
    slug: 'stac',
    name: 'Earth Search STAC',
    description: 'Element84 Earth Search STAC catalog (read-only).',
    url: 'builtin:stac',
    transport: 'builtin' as const,
    versionPin: '1.0.0',
    mutating: false,
    enabled: true,
    scanStatus: 'passed' as const,
  },
  {
    // Server-side agent jobs. Mutating per tool (start/approve/cancel); hidden while AGENT_JOBS_ENABLED is off.
    slug: 'strata-agents',
    name: 'Strata agents',
    description: 'Server-side Strata agent jobs: start, follow, approve and collect results.',
    url: 'builtin:strata-agents',
    transport: 'builtin' as const,
    versionPin: '1.0.0',
    mutating: false,
    enabled: true,
    scanStatus: 'passed' as const,
  },
];

export function createMcpService(deps: {
  repo: McpRepository;
  creditsService: CreditsService;
  eventsService: EventsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
  now?: () => number;
  fetchImpl?: typeof fetch;
  executors?: Record<string, McpExecutor>;
}) {
  const clock = deps.now ?? (() => Date.now());
  const cache = new Map<string, { expiresAt: number; tools: McpToolDefinition[] }>();
  const idempotency = createMcpIdempotency({ repo: deps.repo, now: clock });

  /** A builtin server row without an executor (e.g. a feature that is switched off) stays invisible. */
  function isAvailable(server: { slug: string; transport: 'builtin' | 'http' }): boolean {
    if (deps.executors?.[server.slug] || server.transport === 'http') return true;
    return builtinExecutor(server.slug, deps.fetchImpl) !== undefined;
  }

  function executorFor(server: { slug: string; url: string; transport: 'builtin' | 'http' }): McpExecutor {
    const override = deps.executors?.[server.slug];
    if (override) return override;
    if (server.transport === 'builtin') {
      const builtin = builtinExecutor(server.slug, deps.fetchImpl);
      if (!builtin) throw badGateway(`Unknown builtin MCP server: ${server.slug}`, 'mcp_server_unknown');
      return builtin;
    }
    return createHttpMcpExecutor(server.url);
  }

  async function listedTools(server: { slug: string; url: string; transport: 'builtin' | 'http'; scanStatus: string }) {
    const cached = cache.get(server.slug);
    if (cached && cached.expiresAt > clock()) return cached.tools;
    const tools = await executorFor(server).listTools();
    const blocked = tools.find((tool) => !scanMcpDescription(tool.description).ok);
    if (blocked) {
      await deps.repo.setScanStatus(server.slug, 'blocked').catch(() => undefined);
      throw forbidden(`MCP server ${server.slug} blocked: poisoned tool description`, 'mcp_description_blocked');
    }
    cache.set(server.slug, { expiresAt: clock() + TOOL_CACHE_MS, tools });
    return tools;
  }

  async function toolsForUser(user: UserContext): Promise<McpPolicyTool[]> {
    const [servers, toggles] = await Promise.all([
      deps.repo.listEnabledServers(),
      deps.repo.listUserToggles(user.id),
    ]);
    const toggleByServer = new Map(toggles.map((row) => [row.serverId, row.enabled]));
    const items: McpPolicyTool[] = [];
    for (const server of servers) {
      const enabled = toggleByServer.get(server.id) ?? true;
      let tools: McpToolDefinition[] = [];
      try {
        tools = await listedTools(server);
      } catch {
        continue;
      }
      for (const tool of tools) {
        items.push({
          name: namespacedMcpTool(server.slug, tool.name),
          description: tool.description,
          inputSchema: tool.inputSchema,
          mutating: server.mutating || isMutatingTool(namespacedMcpTool(server.slug, tool.name)),
          serverId: server.slug,
          enabled,
        });
      }
    }
    return items;
  }

  return {
    async listServers(user: UserContext) {
      const [servers, toggles] = await Promise.all([
        deps.repo.listServers(),
        deps.repo.listUserToggles(user.id),
      ]);
      const toggleByServer = new Map(toggles.map((row) => [row.serverId, row.enabled]));
      return {
        items: servers.filter((server) => server.enabled && isAvailable(server)).map((server) => ({
          slug: server.slug,
          name: server.name,
          description: server.description,
          transport: server.transport,
          mutating: server.mutating,
          enabled: toggleByServer.get(server.id) ?? true,
          scanStatus: server.scanStatus,
        })),
      };
    },

    async enableConnectors(user: UserContext, connectors: Array<{ slug: string; enabled?: boolean }>) {
      for (const connector of connectors) {
        const server = await deps.repo.findBySlug(connector.slug);
        if (!server || !server.enabled) continue;
        await deps.repo.upsertUserToggle(user.id, server.id, connector.enabled ?? true);
      }
    },

    async setServerEnabled(user: UserContext, slug: string, enabled: boolean) {
      const server = await deps.repo.findBySlug(slug);
      if (!server || !server.enabled || !isAvailable(server)) throw notFound('MCP server not found', 'mcp_server_not_found');
      await deps.repo.upsertUserToggle(user.id, server.id, enabled);
      return {
        slug: server.slug,
        name: server.name,
        description: server.description,
        transport: server.transport,
        mutating: server.mutating,
        enabled,
        scanStatus: server.scanStatus,
      };
    },

    listToolsForUser: toolsForUser,

    async call(
      user: UserContext,
      input: { name: string; arguments?: Record<string, unknown>; idempotencyKey?: string } & ManagedToolContext,
    ) {
      const parsed = parseMcpToolName(input.name);
      if (!parsed) throw unprocessable('MCP tool name must be mcp__<server>__<tool>', 'mcp_tool_name_invalid');
      const server = await deps.repo.findBySlug(parsed.server);
      if (!server || !server.enabled || server.scanStatus === 'blocked' || !isAvailable(server)) {
        throw notFound('MCP server not found', 'mcp_server_not_found');
      }
      const toggles = await deps.repo.listUserToggles(user.id);
      const toggle = toggles.find((row) => row.serverId === server.id);
      if (toggle && !toggle.enabled) throw forbidden(`MCP server ${server.slug} is disabled`, 'mcp_server_disabled');

      const namespaced = namespacedMcpTool(server.slug, parsed.tool);
      await authorizeManagedTool(deps.auditService, user, namespaced, input);
      const tools = await listedTools(server);
      const definition = tools.find((tool) => tool.name === parsed.tool);
      if (!definition) throw notFound(`MCP tool ${parsed.tool} not found`, 'mcp_tool_not_found');
      const scan = scanMcpDescription(definition.description);
      if (!scan.ok) {
        await deps.repo.setScanStatus(server.slug, 'blocked').catch(() => undefined);
        throw forbidden(scan.reason ?? 'MCP tool description blocked', 'mcp_description_blocked');
      }

      const context = { user, idempotencyKey: input.idempotencyKey, agentMode: input.agent_mode ?? input.agentMode,
        agentRunId: input.agentRunId, agentClientSessionId: input.agentClientSessionId, workspaceId: input.workspaceId,
        chatSessionId: input.chatSessionId };
      return idempotency.run(user.id, input.idempotencyKey, namespaced, async () => {
        if (definition.credits === 0) {
          const output = await executorFor(server).callTool(parsed.tool, input.arguments ?? {}, context);
          return { tool: namespaced, output: wrapUntrusted(`mcp:${namespaced}`, output), creditsCharged: 0 };
        }
        const credits = definition.credits ?? (await deps.pricingRepo.findToolPrice('mcp_call'))?.credits ?? DEFAULT_MCP_CREDITS;
        const accountId = await deps.creditsService.resolveAccountId(user.id);
        const holdId = await deps.creditsService.hold(accountId, credits, { refType: 'tool_request', refId: randomUUID() });
        try {
          const output = await executorFor(server).callTool(parsed.tool, input.arguments ?? {}, context);
          await deps.creditsService.settle(holdId, credits);
          await deps.eventsService.ingest(user, [{ type: 'tool_request', toolName: namespaced, metadata: { creditsCharged: credits } }]);
          return { tool: namespaced, output: wrapUntrusted(`mcp:${namespaced}`, output), creditsCharged: credits };
        } catch (error) {
          await deps.creditsService.release(holdId);
          throw error;
        }
      });
    },
  };
}

export type McpService = ReturnType<typeof createMcpService>;
