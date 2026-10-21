import { Type } from 'typebox';
import { checkCitedSummary } from '../../ai/summary-checks.js';
import type { Section } from './sections.js';

export const PROMPT_VERSION = 'screening-vincoli-summary/1';
export const RULE_VERSION = 'screening-vincoli-checks/1';

export const SummarySchema = Type.Object({
  summary: Type.String({ minLength: 40, maxLength: 1500 }),
  citations: Type.Array(Type.String({ pattern: '^S[0-9]{1,2}$' }), { maxItems: 20 }),
}, { additionalProperties: false });

export const VERDICT_TEXT = { presente: 'presente sull\'area', vicino: 'nelle vicinanze', assente: 'non rilevato', sconosciuto: 'da verificare',
  non_mappato: 'non coperto dalla fonte regionale' } as const;

export interface SummaryFacts {
  language: 'it' | 'en';
  area: { label: string; hectares: number };
  sections: Array<{ id: string; title: string; verdict: string; level: string; classes: Array<{ label: string; pctOfArea: number; minDistanceM: number }> }>;
}

export function summaryFacts(sections: Section[], area: { label: string; areaM2: number }, language: 'it' | 'en'): SummaryFacts {
  return {
    language,
    area: { label: area.label, hectares: Math.round(area.areaM2 / 100) / 100 },
    sections: sections.map((section) => ({ id: section.id, title: section.title, verdict: VERDICT_TEXT[section.verdict], level: section.level,
      classes: section.classes.slice(0, 3).map((item) => ({ label: item.label, pctOfArea: item.pctOfArea, minDistanceM: item.minDistanceM })) })),
  };
}

export function systemPrompt(language: 'it' | 'en'): string {
  return [
    `You write the opening summary of a preliminary land-constraint screening, in ${language === 'it' ? 'Italian' : 'English'}, for a professional user.`,
    'Use only the facts provided. Start with the most severe sections. Cite every section you mention with its id in square brackets, e.g. [S1].',
    'Quote numbers exactly as given; never compute new ones. Never state that something is forbidden: say it requires checks or authorisations.',
    'Sections "da verificare" must be named as not verified, never as absent.',
    'Keep the summary under 90 words, plain prose without lists or markdown: mention only sections with level alta or attenzione and those da verificare.',
    'Output only the JSON object {"summary": string, "citations": ["S1", ...]} and nothing else.',
  ].join(' ');
}

export function userPrompt(facts: SummaryFacts): string {
  return `Facts (JSON): ${JSON.stringify(facts)}`;
}

export function checkSummary(value: unknown, facts: SummaryFacts): string | null {
  // Numbers printed in titles and labels (Natura 2000, D.Lgs 42/2004, Tr 20-50 anni) are facts too.
  const inText = (text: string) => [...text.matchAll(/\d+(?:[.,]\d+)?/gu)].map((match) => Number(match[0].replace(',', '.')));
  const numbers = [facts.area.hectares, facts.sections.length,
    ...facts.sections.flatMap((section) => [...inText(section.title), ...section.classes.flatMap((item) => [item.pctOfArea, item.minDistanceM, ...inText(item.label)])])];
  return checkCitedSummary(value, { ids: facts.sections.map((section) => section.id), numbers, idPattern: /\[?S[0-9]{1,2}\]?/gu });
}

/** Deterministic fallback: the relevant sections, most severe first. */
export function templateSummary(facts: SummaryFacts): { text: string; citations: string[] } {
  const rank: Record<string, number> = { alta: 4, attenzione: 3, da_verificare: 2, info: 1, nessuna: 0 };
  const relevant = facts.sections.filter((section) => section.level !== 'nessuna').sort((a, b) => rank[b.level]! - rank[a.level]!);
  const parts = relevant.map((section) => `${section.title}: ${section.verdict} [${section.id}]`);
  const text = facts.language === 'it'
    ? `Screening preliminare di ${facts.area.label} (${facts.area.hectares} ha). ${parts.length ? `Elementi rilevanti: ${parts.join('; ')}.` : 'Nessun vincolo rilevato dai temi analizzati.'}`
    : `Preliminary screening of ${facts.area.label} (${facts.area.hectares} ha). ${parts.length ? `Relevant items: ${parts.join('; ')}.` : 'No constraint found in the screened themes.'}`;
  return { text, citations: relevant.map((section) => section.id) };
}
