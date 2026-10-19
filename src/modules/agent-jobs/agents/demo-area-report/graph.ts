import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { isAppError } from '../../../../core/errors.js';
import type { Bbox } from '../../../datahub/spatial.js';
import { invokeStructured } from '../../ai/structured-output.js';
import { buildDecisionCase } from '../../agent-jobs.decision-case.js';
import type { AgentJobContext, RunnerOutcome } from '../../agent-jobs.types.js';
import { measureBbox } from './measure.js';
import { municipalitiesInBbox, type MunicipalityEvidence } from './overlay.js';
import { checkSummary, PROMPT_VERSION, RULE_VERSION, SummarySchema, systemPrompt, templateSummary, userPrompt, type SummaryFacts } from './prompt.js';
import { aoiGeoJson, layersGeoJson, reportHtml } from './report.js';

export const CONFIRM_GATE = 'confirm_summary';
const STEPS = 5;
const DISCLAIMER = 'Report dimostrativo generato automaticamente: misure geodetiche del riquadro e involucri ISTAT dei comuni, non i confini amministrativi. Non è un documento ufficiale.';
// Model refusals that should not fail the job: the deterministic template is used instead.
const FALLBACK_CODES = new Set(['agent_job_budget_exhausted', 'model_not_allowed', 'tool_provider_unsupported', 'managed_upstream_not_configured']);

const State = Annotation.Root({
  aoiSha: Annotation<string>(),
  areaKm2: Annotation<number>(),
  perimeterKm: Annotation<number>(),
  municipalities: Annotation<MunicipalityEvidence[]>(),
  municipalitiesTotal: Annotation<number>(),
  index: Annotation<{ version: string; sourceUrl: string; sourceSha256: string }>(),
  halted: Annotation<boolean>(),
  summary: Annotation<{ text: string; citations: string[]; source: string; model: string | null }>(),
});
type GraphState = typeof State.State;

export async function runDemoAreaReport(ctx: AgentJobContext): Promise<RunnerOutcome> {
  const input = ctx.job.input as { bbox: Bbox; title: string; language: 'it' | 'en' };
  const facts = (state: GraphState): SummaryFacts => ({ title: input.title, language: input.language, areaKm2: state.areaKm2,
    perimeterKm: state.perimeterKm, municipalitiesTotal: state.municipalitiesTotal,
    municipalities: state.municipalities.map(({ id, name, province, overlapPct }) => ({ id, name, province, overlapPct })) });

  const graph = new StateGraph(State)
    .addNode('validate_input', async () => ({ aoiSha: await ctx.op('validate_input', { kind: 'artifact', input: input.bbox }, async () => {
      const stored = await ctx.files.put('input/aoi.geojson', aoiGeoJson(input.bbox, input.title), { role: 'input', format: 'GEOJSON' });
      await ctx.progress('validate_input', 1, STEPS);
      return stored.sha256;
    }) }))
    .addNode('measure', async () => ctx.op('measure', { kind: 'compute', input: input.bbox, cost: ctx.job.prices.flat ?? 0 }, async () => {
      await ctx.progress('measure', 2, STEPS);
      return measureBbox(input.bbox);
    }))
    .addNode('admin_overlay', async () => {
      const overlay = await ctx.op('admin_overlay', { kind: 'compute', input: input.bbox }, async () => {
        await ctx.progress('admin_overlay', 3, STEPS);
        return municipalitiesInBbox(input.bbox);
      });
      return { municipalities: overlay.items, municipalitiesTotal: overlay.total, index: overlay.index };
    })
    .addNode('gate', async () => ({ halted: !ctx.job.approvedGates.includes(CONFIRM_GATE) }))
    .addNode('summarize', async (state) => ({ summary: await ctx.op('summarize', { kind: 'llm', input: { facts: facts(state), PROMPT_VERSION } }, async (op) => {
      await ctx.progress('summarize', 4, STEPS);
      const fallback = templateSummary(facts(state));
      try {
        const reply = await invokeStructured(ctx.model, SummarySchema, { system: systemPrompt(input.language), prompt: userPrompt(facts(state)),
          maxTokens: 600, signal: op.signal, remainingCredits: op.remainingCredits, charge: op.charge, check: (value) => checkSummary(value, facts(state)) });
        if (reply) return { text: reply.value.summary, citations: reply.value.citations, source: reply.repaired ? 'model_repaired' : 'model', model: reply.model };
      } catch (error) {
        if (!isAppError(error) || !FALLBACK_CODES.has(error.code)) throw error;
        await ctx.warn('summary_template', { reason: error.code });
      }
      return { text: fallback.text, citations: fallback.citations, source: 'template', model: null };
    }) }))
    .addNode('bundle', async (state) => {
      await ctx.op('bundle', { kind: 'artifact', input: { aoiSha: state.aoiSha, summary: state.summary } }, async () => {
        await ctx.progress('bundle', 5, STEPS);
        const createdAt = ctx.job.createdAt.toISOString();
        const sources = [`ISTAT ${state.index.version} (${state.index.sourceUrl})`, 'Ellissoide WGS84, misure sul riquadro'];
        const evidence = state.municipalities.map((item) => ({ id: item.id, sourceRef: state.index.sourceUrl, description: `${item.name} (${item.province})`,
          retrievedAt: state.index.version, license: 'CC-BY-4.0', method: 'istat-envelope-overlap', sha256: state.index.sourceSha256 }));
        const checks = [
          { code: 'citations_in_evidence', passed: state.summary.citations.every((id) => evidence.some((item) => item.id === id)), severity: 'error' as const, message: 'Citations reference computed evidence', level: 'L0' as const },
          { code: 'summary_source', passed: state.summary.source !== 'template', severity: 'warning' as const, message: `Summary written by ${state.summary.source}`, level: 'L1' as const },
        ];
        const decisionCase = buildDecisionCase({ job: ctx.job, userId: ctx.user.id, inputRefs: [{ type: 'aoi', uri: `strata:agent-jobs/${ctx.job.id}/input/aoi.geojson`, sha256: state.aoiSha }],
          proposal: { areaKm2: state.areaKm2, perimeterKm: state.perimeterKm, municipalities: state.municipalitiesTotal }, evidence, checks,
          model: state.summary.model, promptVersion: PROMPT_VERSION, ruleVersion: RULE_VERSION, actionType: 'create-report-artifact' });
        await ctx.files.put('decision-case.json', JSON.stringify(decisionCase, null, 2), { role: 'decision_case', format: 'JSON', downloadable: true });
        await ctx.files.put('layers.geojson', layersGeoJson(input.bbox, input.title, state.municipalities), { role: 'layer', format: 'GEOJSON', downloadable: true });
        await ctx.files.put('report.html', reportHtml({ title: input.title, summary: state.summary.text, summarySource: state.summary.source, areaKm2: state.areaKm2,
          perimeterKm: state.perimeterKm, municipalities: state.municipalities, municipalitiesTotal: state.municipalitiesTotal, sources, disclaimer: DISCLAIMER, createdAt }),
        { role: 'report', format: 'HTML', downloadable: true });
        await ctx.files.put('result.json', JSON.stringify({ summary: state.summary.text, summarySource: state.summary.source,
          metrics: { areaKm2: state.areaKm2, perimeterKm: state.perimeterKm, municipalities: state.municipalitiesTotal },
          citations: state.municipalities.filter((item) => state.summary.citations.includes(item.id)).map((item) => ({ id: item.id, label: `${item.name} (${item.province})` })),
          provenance: { sourceId: 'agent:demo_area_report', endpointId: `agent:demo_area_report:v${ctx.job.agentVersion}`, sourceName: 'Strata demo area report',
            serviceUri: `strata:agent-jobs/${ctx.job.id}`, license: 'CC-BY-4.0', attribution: 'ISTAT — confini amministrativi a fini statistici; Strata', trustLevel: 'derived' },
          decisionCase: { schemaVersion: decisionCase.schemaVersion, riskLevel: decisionCase.riskLevel, checks: decisionCase.checks.map(({ code, passed }) => ({ code, passed })) },
          disclaimer: DISCLAIMER }), { role: 'output', format: 'JSON', downloadable: true });
        return { files: 5 };
      });
      return {};
    })
    .addEdge(START, 'validate_input').addEdge('validate_input', 'measure').addEdge('measure', 'admin_overlay')
    .addEdge('admin_overlay', 'gate')
    .addConditionalEdges('gate', (state) => (state.halted ? END : 'summarize'))
    .addEdge('summarize', 'bundle').addEdge('bundle', END)
    .compile();

  const state = await graph.invoke({}, { signal: ctx.signal, recursionLimit: 25 });
  if (state.halted) {
    return { kind: 'awaiting_approval', gate: CONFIRM_GATE,
      question: `Generate the cited summary for this area (${state.areaKm2} km², ${state.municipalitiesTotal} municipalities, up to ${ctx.job.prices.llm ?? 0} credits)?`,
      details: { areaKm2: state.areaKm2, municipalities: state.municipalitiesTotal, maxModelCredits: ctx.job.prices.llm ?? 0 } };
  }
  return { kind: 'completed', status: state.summary.source === 'template' ? 'PARTIAL' : 'SUCCEEDED',
    result: { areaKm2: state.areaKm2, perimeterKm: state.perimeterKm, municipalities: state.municipalitiesTotal, summarySource: state.summary.source } };
}
