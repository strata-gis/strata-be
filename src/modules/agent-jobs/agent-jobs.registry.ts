import type { AgentDefinition } from './agent-jobs.types.js';

/** Static catalog of agent definitions; one version per id is runnable at a time. */
export function createAgentRegistry(definitions: readonly AgentDefinition[]) {
  const byId = new Map<string, AgentDefinition>();
  for (const definition of definitions) {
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
