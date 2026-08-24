import { describe, expect, it } from 'vitest';
import { ALL_TOOL_IDS, classifyToolCalls, isMutatingTool, normalizeAllowedTools } from '../../src/core/tools.js';

describe('tools catalog', () => {
  it('expands search alias and keeps web_fetch with web_search', () => {
    const tools = normalizeAllowedTools(['search']);
    expect(tools).toContain('web_search');
    expect(tools).toContain('web_fetch');
    expect(tools).toContain('search_workspace');
  });

  it('classifies mutating and read-only tools', () => {
    expect(ALL_TOOL_IDS).toContain('echo');
    expect(ALL_TOOL_IDS).toContain('run_python');
    expect(ALL_TOOL_IDS).toContain('trees_detect');
    expect(isMutatingTool('echo')).toBe(false);
    expect(isMutatingTool('trees_detect')).toBe(true);
    expect(isMutatingTool('read_file')).toBe(false);
    expect(isMutatingTool('run_python')).toBe(true);
    const classified = classifyToolCalls(['echo', 'read_file', 'web_search', 'run_python']);
    expect(classified.readOnly).toEqual(['echo', 'read_file', 'web_search']);
    expect(classified.mutating).toEqual(['run_python']);
    expect(classified.serverManaged).toEqual(['web_search']);
  });
});
