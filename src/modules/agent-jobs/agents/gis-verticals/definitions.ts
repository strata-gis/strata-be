import { Type } from 'typebox';
import type { AgentDefinition } from '../../agent-jobs.types.js';

function gisOnlyDefinition(input: { id: string; title: string; description: string; fixture: string }): AgentDefinition {
  return {
    id: input.id,
    version: 1,
    title: input.title,
    description: input.description,
    inputSchema: Type.Object({ fixture: Type.Literal(input.fixture) }, { additionalProperties: false }),
    tiers: [],
    pricing: { flatToolPrice: `agent_${input.id}`, flatFallbackCredits: 1, llmMaxCredits: 0 },
    gates: [],
    phases: [{ id: 'gis_worker', label: 'Inspect synthetic GIS fixture' }],
    deadlineMs: 15 * 60_000,
    promptVersion: 'deterministic-v1',
    executorKinds: ['GIS_WORKER'],
    validateInput(raw) {
      return { fixture: (raw as { fixture: string }).fixture };
    },
    createRunner: () => ({
      async run() {
        throw new Error(`${input.id} must run in the isolated GIS worker`);
      },
    }),
  };
}

export const urbanGreenDefinition = gisOnlyDefinition({
  id: 'urban_green',
  title: 'Urban Green',
  description: 'Read-only inspection of the synthetic urban-green inventory fixture.',
  fixture: 'urban-green-v1',
});

export const dataQualityInspectorDefinition = gisOnlyDefinition({
  id: 'data_quality_inspector',
  title: 'Data Quality Inspector',
  description: 'Read-only CRS, schema and geometry checks against a synthetic fixture.',
  fixture: 'data-quality-v1',
});
