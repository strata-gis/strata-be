import { buildDecisionCase } from '../../agent-jobs.decision-case.js';
import type { AgentJobContext } from '../../agent-jobs.types.js';
import type { ThemeAcquisition } from './acquire.js';
import type { ScreeningPack } from './pack.js';
import { PROMPT_VERSION, RULE_VERSION } from './prompt.js';
import { reportHtml } from './report.js';
import type { Section } from './sections.js';
import { overallLevel } from './sections.js';

export interface BundleInput {
  pack: ScreeningPack;
  title: string;
  areaLabel: string;
  areaM2: number;
  areaSha: string;
  sections: Section[];
  acquisitions: Array<Pick<ThemeAcquisition, 'themeId' | 'status' | 'emptyVerified' | 'truncated' | 'features'>>;
  summary: { text: string; citations: string[]; source: string; model: string | null };
}

/** Writes result.json, report.html and decision-case.json; returns the metadata kept on the job row. */
export async function writeScreeningBundle(ctx: AgentJobContext, input: BundleInput) {
  const createdAt = ctx.job.createdAt.toISOString();
  const overall = overallLevel(input.sections);
  const checks = [
    ...input.acquisitions.map((item) => ({ code: `${item.themeId}:service`, passed: item.status === 'ok', severity: 'warning' as const,
      message: item.status === 'ok' ? 'Service answered' : 'Service did not answer', level: 'L0' as const })),
    ...input.acquisitions.filter((item) => item.status === 'ok' && item.features.length === 0).map((item) => ({ code: `${item.themeId}:empty_verified`,
      passed: item.emptyVerified, severity: 'warning' as const, message: 'Empty result confirmed by the health area', level: 'L0' as const })),
    { code: 'citations_in_sections', passed: input.summary.citations.every((id) => input.sections.some((section) => section.id === id)),
      severity: 'error' as const, message: 'Summary cites existing sections', level: 'L1' as const },
  ];
  const decisionCase = buildDecisionCase({ job: ctx.job, userId: ctx.user.id,
    inputRefs: [{ type: 'area', uri: `strata:agent-jobs/${ctx.job.id}/area.geojson`, sha256: input.areaSha }],
    proposal: { overall, sections: input.sections.map(({ id, themeId, verdict, level }) => ({ id, themeId, verdict, level })) },
    evidence: input.sections.flatMap((section) => section.sources.map((source) => ({ id: section.id, sourceRef: source.endpoint,
      description: `${source.provider} – ${source.dataset}`, retrievedAt: source.retrievedAt, license: source.licence, method: section.method }))),
    checks, model: input.summary.model, promptVersion: PROMPT_VERSION, ruleVersion: `${RULE_VERSION}+${input.pack.id}/v${input.pack.version}`,
    actionType: 'create-screening-report' });
  await ctx.files.put('decision-case.json', JSON.stringify(decisionCase, null, 2), { role: 'decision_case', format: 'JSON', downloadable: true });
  await ctx.files.put('report.html', reportHtml({ title: input.title, areaLabel: input.areaLabel, areaM2: input.areaM2, summary: input.summary.text,
    summarySource: input.summary.source, overall, sections: input.sections, severityStatus: input.pack.severityStatus,
    sourceLevel: input.pack.sourceLevel, notCovered: input.pack.notCovered, disclaimer: input.pack.disclaimer, createdAt }), { role: 'report', format: 'HTML', downloadable: true });
  const first = input.sections[0]?.sources[0];
  await ctx.files.put('result.json', JSON.stringify({
    summary: input.summary.text, summarySource: input.summary.source,
    metrics: { areaM2: input.areaM2, overall: overall.level, unknownSections: overall.unknown,
      sourceLevel: input.pack.sourceLevel, notCovered: input.pack.notCovered,
      sections: input.sections.map(({ id, themeId, verdict, level }) => ({ id, themeId, verdict, level })) },
    citations: input.sections.filter((section) => input.summary.citations.includes(section.id)).map((section) => ({ id: section.id, label: section.title })),
    sections: input.sections,
    provenance: { sourceId: `agent:${ctx.job.agentId}`, endpointId: `agent:${ctx.job.agentId}:v${ctx.job.agentVersion}`, sourceName: 'Strata screening vincoli',
      serviceUri: `strata:agent-jobs/${ctx.job.id}`, license: 'CC-BY-4.0 (fonti) – elaborazione Strata',
      attribution: [...new Set(input.sections.flatMap((section) => section.sources.map((source) => source.attribution)))].join('; ') || first?.attribution || 'Strata',
      trustLevel: 'derived' },
    decisionCase: { schemaVersion: decisionCase.schemaVersion, riskLevel: decisionCase.riskLevel, checks: checks.map(({ code, passed }) => ({ code, passed })) },
    disclaimer: input.pack.disclaimer,
  }), { role: 'output', format: 'JSON', downloadable: true });
  return { overall: overall.level, unknownSections: overall.unknown, areaM2: input.areaM2, summarySource: input.summary.source,
    sections: input.sections.map(({ id, themeId, verdict, level }) => ({ id, themeId, verdict, level })) };
}
