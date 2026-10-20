import type { AgentDefinition } from './agent-jobs.types.js';

/**
 * Static catalog of agent definitions; one version per id is runnable at a time. `enabled` is the
 * comma-separated AGENT_JOBS_AGENTS list: when set, only those agents are exposed (an unknown id
 * fails at boot so a typo cannot silently hide every agent).
 */
export function createAgentRegistry(definitions: readonly AgentDefinition[], enabled = '') {
  const wanted = enabled.split(',').map((id) => id.trim()).filter(Boolean);
  const unknown = wanted.filter((id) => !definitions.some((definition) => definition.id === id));
  if (unknown.length) throw new Error(`Unknown agent in AGENT_JOBS_AGENTS: ${unknown.join(', ')}`);
  const byId = new Map<string, AgentDefinition>();
  for (const definition of definitions) {
    if (wanted.length && !wanted.includes(definition.id)) continue;
    if (!/^[a-z][a-z0-9_]{2,40}$/u.test(definition.id)) throw new Error(`Invalid agent id ${definition.id}`);
    if (byId.has(definition.id)) throw new Error(`Duplicate agent definition ${definition.id}`);
    byId.set(definition.id, definition);
  }
  return {
    get(id: string, version?: number): AgentDefinition | undefined {
      const definition = byId.get(id);
      return definition && (version === undefined || definition.version === version) ? definition : undefined;
    },
    list(tier?: string): AgentDefinition[] {
      return [...byId.values()].filter((definition) => !tier || definition.tiers.length === 0 || definition.tiers.includes(tier));
    },
    allows(definition: AgentDefinition, tier: string): boolean {
      return definition.tiers.length === 0 || definition.tiers.includes(tier);
    },
  };
}

export type AgentRegistry = ReturnType<typeof createAgentRegistry>;
