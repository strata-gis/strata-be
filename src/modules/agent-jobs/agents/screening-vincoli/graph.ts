import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { isAppError } from '../../../../core/errors.js';
import type { AdeCadastreClient } from '../../../datahub/connectors/ade-cadastre.connector.js';
import { invokeStructured } from '../../ai/structured-output.js';
import type { AgentJobContext, RunnerOutcome } from '../../agent-jobs.types.js';
import type { ScreeningArea, ThemeAcquirer, ThemeAcquisition } from './acquire.js';
import { writeScreeningBundle } from './bundle.js';
import type { ResolvedInput } from './input.js';
import { runOverlay, type ClassOverlay } from './overlay.js';
import type { ScreeningPack } from './pack.js';
import { checkSummary, PROMPT_VERSION, SummarySchema, summaryFacts, systemPrompt, templateSummary, userPrompt } from './prompt.js';
import { buildSections } from './sections.js';
import { geometryToUtm32 } from './utm.js';

export const LARGE_AREA_GATE = 'confirm_large_area';
const FALLBACK_CODES = new Set(['agent_job_budget_exhausted', 'model_not_allowed', 'tool_provider_unsupported', 'managed_upstream_not_configured']);

interface ResolvedArea extends ScreeningArea { label: string; areaM2: number; lonLatGeometry: { type: 'MultiPolygon'; coordinates: number[][][][] } }

function shoelace(rings: number[][][]): number {
  return rings.reduce((total, ring, index) => {
    let sum = 0;
    for (let i = 0; i + 1 < ring.length; i += 1) sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
    return total + (index === 0 ? 1 : -1) * Math.abs(sum) / 2;
  }, 0);
}

const State = Annotation.Root({
  area: Annotation<ResolvedArea>(),
  areaSha: Annotation<string>(),
  halted: Annotation<boolean>(),
  acquisitions: Annotation<ThemeAcquisition[]>(),
  overlay: Annotation<{ areaM2: number; classes: ClassOverlay[] }>(),
  summary: Annotation<{ text: string; citations: string[]; source: string; model: string | null }>(),
});

export function createScreeningRunner(deps: { pack: ScreeningPack; cadastre: AdeCadastreClient; acquirer: ThemeAcquirer }) {
  const { pack } = deps;
  const steps = 3 + pack.themes.length;

  return async function run(ctx: AgentJobContext): Promise<RunnerOutcome> {
    const input = ctx.job.input as unknown as ResolvedInput;
    const graph = new StateGraph(State)
      .addNode('resolve_input', async () => {
        const area = await ctx.op('resolve_input', { kind: 'fetch', input, cost: ctx.job.prices.flat ?? 0 }, async (op): Promise<ResolvedArea> => {
          await ctx.progress('resolve_input', 1, steps);
          let polygons: number[][][][];
          let label: string;
          if (input.mode === 'parcel') {
            const found = await deps.cadastre.findParcel({ belfiore: input.belfiore, municipalityBbox: input.municipalityBbox, sheet: input.foglio,
              parcel: input.particella, ...(input.sezione ? { section: input.sezione } : {}) }, op.signal);
            polygons = found.parcel.polygons;
            label = `${input.comune} (${input.province}), foglio ${input.foglio}, particella ${input.particella}`;
          } else {
            const [w, s, e, n] = input.bbox;
            polygons = [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]];
            label = input.title;
          }
          const lonLatGeometry = { type: 'MultiPolygon' as const, coordinates: polygons };
          const utm = geometryToUtm32(lonLatGeometry);
          const points = polygons.flat(2);
          const lons = points.map((p) => p[0]!);
          const lats = points.map((p) => p[1]!);
          return { label, lonLatGeometry, utmRings: utm.coordinates.flat(1), areaM2: utm.coordinates.reduce((sum, rings) => sum + shoelace(rings), 0),
            lonLatBbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] };
        });
        const stored = await ctx.op('area_file', { kind: 'artifact', input: area.lonLatGeometry }, async () => ctx.files.put('area.geojson',
          JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { label: area.label }, geometry: area.lonLatGeometry }] }),
          { role: 'input', format: 'GEOJSON', downloadable: true }));
        return { area, areaSha: stored.sha256 };
      })
      .addNode('gate', async (state) => ({ halted: state.area.areaM2 / 1e6 > pack.limits.approvalAboveKm2 && !ctx.job.approvedGates.includes(LARGE_AREA_GATE) }))
      .addNode('acquire', async (state) => {
        const acquisitions: ThemeAcquisition[] = [];
        for (const [index, theme] of pack.themes.entries()) {
          acquisitions.push(await ctx.op(`fetch:${theme.id}`, { kind: 'fetch', input: { theme: theme.id, version: pack.version, bbox: state.area.lonLatBbox } }, async (op) => {
            await ctx.progress(`acquire:${theme.id}`, 2 + index, steps);
            return deps.acquirer.acquire(theme, state.area, op.signal);
          }));
        }
        return { acquisitions };
      })
      .addNode('run_overlay', async (state) => ({ overlay: await ctx.op('overlay', { kind: 'compute', input: { pack: pack.version,
        counts: state.acquisitions.map((item) => [item.themeId, item.features.length]) } }, async (op) => {
        await ctx.progress('overlay', steps - 1, steps);
        const result = await runOverlay({ workDir: join(tmpdir(), 'strata-screening', ctx.job.id), signal: op.signal,
          area: { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: geometryToUtm32(state.area.lonLatGeometry).coordinates } },
          features: state.acquisitions.flatMap((item) => item.features) });
        await ctx.files.put('layers.gpkg', result.layersGpkg, { role: 'layer', format: 'GPKG', downloadable: true });
        return { areaM2: result.areaM2, classes: result.classes };
      }) }))
      .addNode('summarize', async (state) => {
        const sections = buildSections(pack, state.acquisitions, state.overlay.classes);
        const facts = summaryFacts(sections, { label: state.area.label, areaM2: state.overlay.areaM2 }, input.language, pack.sourceLevel);
        return { summary: await ctx.op('summarize', { kind: 'llm', input: { facts, PROMPT_VERSION } }, async (op) => {
          await ctx.progress('summarize', steps, steps);
          try {
            const reply = await invokeStructured(ctx.model, SummarySchema, { system: systemPrompt(input.language), prompt: userPrompt(facts), maxTokens: 900,
              signal: op.signal, remainingCredits: op.remainingCredits, charge: op.charge, check: (value) => checkSummary(value, facts) });
            if (reply) return { text: reply.value.summary, citations: reply.value.citations, source: reply.repaired ? 'model_repaired' : 'model', model: reply.model };
          } catch (error) {
            if (!isAppError(error) || !FALLBACK_CODES.has(error.code)) throw error;
            await ctx.warn('summary_template', { reason: error.code });
          }
          const fallback = templateSummary(facts);
          return { text: fallback.text, citations: fallback.citations, source: 'template', model: null };
        }) };
      })
      .addEdge(START, 'resolve_input').addEdge('resolve_input', 'gate')
      .addConditionalEdges('gate', (state) => (state.halted ? END : 'acquire'))
      .addEdge('acquire', 'run_overlay').addEdge('run_overlay', 'summarize').addEdge('summarize', END)
      .compile();

    const state = await graph.invoke({}, { signal: ctx.signal, recursionLimit: 25 });
    if (state.halted) {
      const km2 = Math.round(state.area.areaM2 / 1e4) / 100;
      return { kind: 'awaiting_approval', gate: LARGE_AREA_GATE, question: `Screen ${state.area.label} (${km2} km², above ${pack.limits.approvalAboveKm2} km²)?`,
        details: { areaKm2: km2, themes: pack.themes.length } };
    }
    const sections = buildSections(pack, state.acquisitions, state.overlay.classes);
    const result = await ctx.op('bundle', { kind: 'artifact', input: { areaSha: state.areaSha, summary: state.summary, sections } }, () =>
      writeScreeningBundle(ctx, { pack, title: input.title, areaLabel: state.area.label, areaM2: state.overlay.areaM2, areaSha: state.areaSha,
        sections, acquisitions: state.acquisitions, summary: state.summary }));
    const partial = state.summary.source === 'template' || result.unknownSections > 0;
    return { kind: 'completed', status: partial ? 'PARTIAL' : 'SUCCEEDED', result };
  };
}
