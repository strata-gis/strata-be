import { createAdeCadastreClient, type AdeCadastreClient, type SheetIndexCache } from '../../../datahub/connectors/ade-cadastre.connector.js';
import type { CadastralFeature } from '../../../datahub/connectors/ade-cadastre.gml.js';
import { createArcgisRestClient } from '../../../datahub/connectors/arcgis-rest.connector.js';
import type { AgentDefinition } from '../../agent-jobs.types.js';
import { createThemeAcquirer, type ThemeAcquirer } from './acquire.js';
import { LARGE_AREA_GATE, createScreeningRunner } from './graph.js';
import { ScreeningInput, resolveScreeningInput } from './input.js';
import { loadScreeningPack, type ScreeningPack } from './pack.js';
import { PROMPT_VERSION } from './prompt.js';

const SHEET_CACHE_TTL_MS = 7 * 86_400_000;

/** Process-local foglio index (public data); avoids re-scanning a comune for every parcel. */
function memorySheetCache(): SheetIndexCache {
  const entries = new Map<string, { at: number; sheets: CadastralFeature[] }>();
  return {
    async get(belfiore) {
      const entry = entries.get(belfiore);
      return entry && Date.now() - entry.at < SHEET_CACHE_TTL_MS ? entry.sheets : null;
    },
    async put(belfiore, sheets) { entries.set(belfiore, { at: Date.now(), sheets }); },
  };
}

/**
 * Constraint screening for a cadastral parcel or a bounding box in Lombardia. Region, themes,
 * classes, severities and licences come from the pack (configuration, no regional logic in code).
 */
export function createScreeningVincoliDefinition(deps: { pack?: ScreeningPack; cadastre?: AdeCadastreClient; acquirer?: ThemeAcquirer } = {}): AgentDefinition {
  const pack = deps.pack ?? loadScreeningPack(new URL('../../../../../datasets/agent-packs/screening-vincoli/lombardia.json', import.meta.url));
  const cadastre = deps.cadastre ?? createAdeCadastreClient({ cache: memorySheetCache() });
  const acquirer = deps.acquirer ?? createThemeAcquirer({ arcgis: createArcgisRestClient() });
  const run = createScreeningRunner({ pack, cadastre, acquirer });
  return {
    id: 'screening_vincoli',
    version: 1,
    title: `Screening vincoli (${pack.region.name})`,
    description: `Preliminary screening of a cadastral parcel (comune, foglio, particella) or a bounding box in ${pack.region.name} against `
      + `${pack.themes.length} public constraint themes (flood and landslide hazard, PAI bands, Natura 2000, protected areas, landscape constraints, `
      + 'woods, geological feasibility, seismic zone). Returns verdicts per theme with sources, a GeoPackage and an HTML report.',
    inputSchema: ScreeningInput,
    tiers: [],
    // Provisional prices: the commercial price comes from the price list (decided by the owner).
    pricing: { flatToolPrice: 'agent_screening_vincoli', flatFallbackCredits: 10, llmMaxCredits: 6 },
    gates: [{ id: LARGE_AREA_GATE, title: `Confirm areas above ${pack.limits.approvalAboveKm2} km²` }],
    phases: [{ id: 'resolve_input', label: 'Find the parcel or area' }, ...pack.themes.map((theme) => ({ id: `acquire:${theme.id}`, label: theme.title })),
      { id: 'overlay', label: 'Overlay' }, { id: 'summarize', label: 'Cited summary' }],
    deadlineMs: 20 * 60_000,
    promptVersion: PROMPT_VERSION,
    validateInput: (input) => resolveScreeningInput(input, pack) as unknown as Record<string, unknown>,
    createRunner: () => ({ run }),
  };
}
