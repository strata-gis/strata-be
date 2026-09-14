import { badGateway } from '../../core/errors.js';
import type { McpExecutor, McpToolDefinition } from './mcp.types.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const STAC_URL = 'https://earth-search.aws.element84.com/v1/search';
const USER_AGENT = 'StrataGIS/1.0 (https://getstrata.org; mcp-builtin)';

async function readJson(url: string, init: RequestInit | undefined, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    ...init,
    headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...(init?.headers ?? {}) },
  });
  if (!response.ok) throw badGateway(`MCP builtin upstream failed (${response.status})`, 'mcp_upstream_failed');
  return response.json();
}

export function createNominatimExecutor(fetchImpl: typeof fetch = fetch): McpExecutor {
  const tools: McpToolDefinition[] = [{
    name: 'geocode',
    description: 'Geocode a place name with OpenStreetMap Nominatim. Returns ranked coordinates and display names.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Free-text place, address, or landmark' },
        limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
      },
    },
  }];
  return {
    async listTools() { return tools; },
    async callTool(name, args) {
      if (name !== 'geocode') throw badGateway(`Unknown Nominatim tool: ${name}`, 'mcp_tool_unknown');
      const query = String(args.query ?? '').trim();
      if (!query) throw badGateway('Nominatim geocode requires query', 'mcp_tool_invalid');
      const limit = Math.min(10, Math.max(1, Number(args.limit) || 5));
      const url = `${NOMINATIM_URL}?q=${encodeURIComponent(query)}&format=jsonv2&limit=${limit}`;
      const items = await readJson(url, { method: 'GET' }, fetchImpl) as Array<Record<string, unknown>>;
      return {
        items: items.slice(0, limit).map((item) => ({
          displayName: item.display_name,
          lat: item.lat,
          lon: item.lon,
          type: item.type,
          importance: item.importance,
        })),
      };
    },
  };
}

export function createStacExecutor(fetchImpl: typeof fetch = fetch): McpExecutor {
  const tools: McpToolDefinition[] = [{
    name: 'search',
    description: 'Search the public Element84 Earth Search STAC catalog for satellite items. Read-only.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Free-text or collection hint such as sentinel-2-l2a' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
        bbox: {
          type: 'array',
          items: { type: 'number' },
          minItems: 4,
          maxItems: 4,
          description: 'Optional bounding box [west, south, east, north]',
        },
      },
    },
  }];
  return {
    async listTools() { return tools; },
    async callTool(name, args) {
      if (name !== 'search') throw badGateway(`Unknown STAC tool: ${name}`, 'mcp_tool_unknown');
      const query = String(args.query ?? '').trim();
      if (!query) throw badGateway('STAC search requires query', 'mcp_tool_invalid');
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 5));
      const body: Record<string, unknown> = { limit, query: { q: query } };
      if (Array.isArray(args.bbox) && args.bbox.length === 4) body.bbox = args.bbox;
      const payload = await readJson(STAC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, fetchImpl) as { features?: Array<Record<string, unknown>> };
      return {
        items: (payload.features ?? []).slice(0, limit).map((feature) => ({
          id: feature.id,
          collection: feature.collection,
          datetime: (feature.properties as { datetime?: string } | undefined)?.datetime,
        })),
      };
    },
  };
}

export function builtinExecutor(slug: string, fetchImpl: typeof fetch = fetch): McpExecutor | undefined {
  if (slug === 'nominatim') return createNominatimExecutor(fetchImpl);
  if (slug === 'stac') return createStacExecutor(fetchImpl);
  return undefined;
}
