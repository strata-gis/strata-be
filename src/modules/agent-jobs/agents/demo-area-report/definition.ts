import { Type } from 'typebox';
import { badRequest } from '../../../../core/errors.js';
import { asBbox } from '../../../datahub/spatial.js';
import type { AgentDefinition } from '../../agent-jobs.types.js';
import { CONFIRM_GATE, runDemoAreaReport } from './graph.js';
import { measureBbox } from './measure.js';
import { PROMPT_VERSION } from './prompt.js';

const MAX_AREA_KM2 = 2500;
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** Demo agent: same shape as the constraint screening (resolve, measure, overlay, gate, summary, bundle), no external calls. */
export const demoAreaReportDefinition: AgentDefinition = {
  id: 'demo_area_report',
  version: 1,
  title: 'Area report (demo)',
  description: 'Measures a bounding box on the WGS84 ellipsoid, lists the ISTAT municipalities it touches and writes a cited summary with a GeoJSON layer and an HTML report.',
  inputSchema: Type.Object({
    bbox: Type.Array(Type.Number(), { minItems: 4, maxItems: 4, description: '[west, south, east, north] in EPSG:4326 degrees' }),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    language: Type.Optional(Type.Union([Type.Literal('it'), Type.Literal('en')])),
  }, { additionalProperties: false }),
  tiers: [],
  pricing: { flatToolPrice: 'agent_demo_area_report', flatFallbackCredits: 1, llmMaxCredits: 4 },
  gates: [{ id: CONFIRM_GATE, title: 'Confirm the model-written summary' }],
  phases: [
    { id: 'validate_input', label: 'Check the area' },
    { id: 'measure', label: 'Measure area and perimeter' },
    { id: 'admin_overlay', label: 'Find municipalities' },
    { id: 'summarize', label: 'Write the cited summary' },
    { id: 'bundle', label: 'Prepare files' },
  ],
  deadlineMs: 10 * 60_000,
  promptVersion: PROMPT_VERSION,
  validateInput(raw) {
    const input = raw as { bbox: number[]; title?: string; language?: 'it' | 'en' };
    const bbox = asBbox(input.bbox);
    if (!bbox) throw badRequest('bbox must be [west, south, east, north] in EPSG:4326 with west < east and south < north', 'agent_input_invalid');
    const rounded = bbox.map(round6) as typeof bbox;
    const { areaKm2 } = measureBbox(rounded);
    if (areaKm2 > MAX_AREA_KM2) throw badRequest(`The area is ${areaKm2} km²; the limit is ${MAX_AREA_KM2} km²`, 'agent_input_too_large');
    return { bbox: rounded, title: input.title?.trim() || 'Area', language: input.language ?? 'it' };
  },
  createRunner: () => ({ run: runDemoAreaReport }),
};
