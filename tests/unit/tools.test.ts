import { describe, expect, it } from 'vitest';
import { ALL_TOOL_IDS, classifyToolCalls, isMutatingTool, normalizeAllowedTools } from '../../src/core/tools.js';

describe('tools catalog', () => {
  it('expands search alias and keeps web_fetch with web_search', () => {
    const tools = normalizeAllowedTools(['search']);
    expect(tools).toContain('web_search');
    expect(tools).toContain('web_fetch');
    expect(tools).toContain('search_workspace');
    expect(tools).toContain('discovery_resolve');
  });

  it('classifies mutating and read-only tools', () => {
    expect(ALL_TOOL_IDS).toContain('echo');
    expect(ALL_TOOL_IDS).toContain('run_python');
    expect(ALL_TOOL_IDS).toContain('trees_detect');
    expect(ALL_TOOL_IDS).toContain('list_database_connections');
    expect(ALL_TOOL_IDS).toContain('describe_database_schema');
    expect(ALL_TOOL_IDS).toContain('query_sql');
    expect(ALL_TOOL_IDS).toContain('execute_sql');
    expect(ALL_TOOL_IDS).toContain('export_layer_to_postgis');
    expect(ALL_TOOL_IDS).toContain('discovery_resolve');
    expect(ALL_TOOL_IDS).toContain('discovery_run');
    expect(isMutatingTool('discovery_resolve')).toBe(false);
    expect(isMutatingTool('discovery_run')).toBe(true);
    expect(isMutatingTool('echo')).toBe(false);
    expect(isMutatingTool('trees_detect')).toBe(true);
    expect(isMutatingTool('read_file')).toBe(false);
    expect(isMutatingTool('run_python')).toBe(true);
    expect(isMutatingTool('query_sql')).toBe(false);
    expect(isMutatingTool('execute_sql')).toBe(true);
    expect(isMutatingTool('export_layer_to_postgis')).toBe(true);
    const classified = classifyToolCalls(['echo', 'read_file', 'web_search', 'run_python']);
    expect(classified.readOnly).toEqual(['echo', 'read_file', 'web_search']);
    expect(classified.mutating).toEqual(['run_python']);
    expect(classified.serverManaged).toEqual(['web_search']);
    expect(classifyToolCalls(['discovery_resolve']).serverManaged).toEqual(['discovery_resolve']);
    expect(isMutatingTool('mcp__nominatim__geocode')).toBe(false);
    expect(classifyToolCalls(['mcp__nominatim__geocode']).serverManaged).toEqual(['mcp__nominatim__geocode']);
  });
});
