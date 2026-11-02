export const READ_ONLY_TOOL_IDS = [
  'echo',
  'web_search',
  'web_fetch',
  'catalog_search',
  'discovery_resolve',
  'discovery_search',
  'discovery_status',
  'search_workspace',
  'read_file',
  'list_files',
  'search_files',
  'list_project_layers',
  'get_active_canvas_extent',
  'capture_map_canvas',
  'read_message_log',
  'describe_layer',
  'query_features',
  'identify_features_at',
  'index_status',
  'list_database_connections',
  'describe_database_schema',
  'query_sql',
  'read_chat_history',
] as const;

export const MUTATING_TOOL_IDS = [
  'set_canvas_extent',
  'execute_sql',
  'export_layer_to_postgis',
  'add_layer_from_file',
  'add_layer_from_service',
  'reorder_layers',
  'run_processing_algorithm',
  'edit_feature_geometry',
  'update_feature_attributes',
  'calculate_field',
  'batch_update_attributes',
  'select_features',
  'manage_project',
  'configure_snapping',
  'style_layer',
  'style_layer_advanced',
  'create_print_layout',
  'edit_print_layout',
  'export_map',
  'propose_edit',
  'propose_create_file',
  'propose_delete_file',
  'propose_multi_edit',
  'run_python',
  'install_python_package',
  'download_file',
  'reindex_workspace',
  'reindex_layers',
  'datahub_extract',
  'discovery_run',
  'discovery_cancel',
  'trees_detect',
] as const;

export const ALL_TOOL_IDS = [...READ_ONLY_TOOL_IDS, ...MUTATING_TOOL_IDS] as const;

export const SERVER_MANAGED_TOOL_IDS = ['web_search', 'web_fetch', 'catalog_search', 'discovery_resolve', 'discovery_search', 'discovery_status'] as const;

const MCP_READ_ONLY_SERVERS = new Set(['nominatim', 'stac']);
/** Read-only tools on servers that also expose mutating ones (decided by name: policy, gateway and chat agree). */
export const MCP_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'mcp__strata-agents__agent_job_status',
  'mcp__strata-agents__agent_job_result',
  'mcp__strata-agents__agent_job_list',
  'mcp__strata-agents__agent_job_quote',
]);

const READ_ONLY_TOOLS = new Set<string>(READ_ONLY_TOOL_IDS);
const SERVER_MANAGED_TOOLS = new Set<string>(SERVER_MANAGED_TOOL_IDS);

export function normalizeAllowedTools(tools: string[]): string[] {
  const normalized: string[] = [];
  const add = (tool: string) => {
    if (!normalized.includes(tool)) normalized.push(tool);
  };
  const addMany = (items: string[]) => items.forEach(add);

  for (const tool of tools) {
    if (tool === 'search') {
      addMany(['search_workspace', 'web_search', 'web_fetch', 'catalog_search', 'discovery_resolve']);
    } else if (tool === 'code') {
      addMany([...MUTATING_TOOL_IDS]);
    } else if (tool === 'vision') {
      add('capture_map_canvas');
    } else {
      add(tool);
    }
  }
  if (normalized.includes('web_search')) {
    add('web_fetch');
    add('catalog_search');
    add('discovery_resolve');
  }
  if (normalized.includes('discovery_resolve')) addMany(['discovery_search', 'discovery_status']);
  if (normalized.includes('discovery_run')) add('discovery_cancel');
  return normalized;
}

export function isMutatingTool(tool: string): boolean {
  if (READ_ONLY_TOOLS.has(tool) || MCP_READ_ONLY_TOOLS.has(tool)) return false;
  const match = /^mcp__([a-z0-9-]+)__/.exec(tool);
  if (match?.[1] && MCP_READ_ONLY_SERVERS.has(match[1])) return false;
  return true;
}

export function classifyToolCalls(names: string[]): {
  readOnly: string[];
  mutating: string[];
  serverManaged: string[];
} {
  const readOnly: string[] = [];
  const mutating: string[] = [];
  const serverManaged: string[] = [];
  for (const name of names) {
    if (SERVER_MANAGED_TOOLS.has(name) || name.startsWith('mcp__')) serverManaged.push(name);
    if (isMutatingTool(name)) mutating.push(name);
    else readOnly.push(name);
  }
  return { readOnly, mutating, serverManaged };
}
