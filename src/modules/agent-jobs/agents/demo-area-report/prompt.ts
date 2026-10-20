import { Type } from 'typebox';
import { checkCitedSummary } from '../../ai/summary-checks.js';
import type { MunicipalityEvidence } from './overlay.js';

export const PROMPT_VERSION = 'demo-area-report-summary/1';
export const RULE_VERSION = 'demo-area-report-checks/1';

export const SummarySchema = Type.Object({
  summary: Type.String({ minLength: 20, maxLength: 1200 }),
  citations: Type.Array(Type.String({ pattern: '^E[0-9]{1,2}$' }), { maxItems: 20 }),
}, { additionalProperties: false });

export interface SummaryFacts {
  title: string;
  language: 'it' | 'en';
  areaKm2: number;
  perimeterKm: number;
  municipalities: Array<Pick<MunicipalityEvidence, 'id' | 'name' | 'province' | 'overlapPct'>>;
  municipalitiesTotal: number;
}

export function systemPrompt(language: 'it' | 'en'): string {
  return [
    `You write a short factual summary of a map area in ${language === 'it' ? 'Italian' : 'English'}.`,
    'Use only the facts provided. Cite municipalities with their evidence id in square brackets, for example [E1].',
    'Quote numbers exactly as given; do not compute new ones. Do not mention coordinates.',
    'Reply with a JSON object: {"summary": string, "citations": ["E1", ...]}.',
  ].join(' ');
}

export function userPrompt(facts: SummaryFacts): string {
  return `Facts (JSON): ${JSON.stringify(facts)}`;
}

/** Every citation must exist and every number must be one of the computed facts. */
export function checkSummary(value: unknown, facts: SummaryFacts): string | null {
  return checkCitedSummary(value, { ids: facts.municipalities.map((item) => item.id), idPattern: /\[?E[0-9]{1,2}\]?/gu,
    numbers: [facts.areaKm2, facts.perimeterKm, facts.municipalitiesTotal, facts.municipalities.length, ...facts.municipalities.map((item) => item.overlapPct)] });
}

/** Deterministic fallback when the model is unavailable or keeps failing the checks. */
export function templateSummary(facts: SummaryFacts): { text: string; citations: string[] } {
  const top = facts.municipalities.slice(0, 3);
  const names = top.map((item) => `${item.name} [${item.id}]`).join(', ');
  const text = facts.language === 'it'
    ? `L'area "${facts.title}" misura ${facts.areaKm2} km² con un perimetro di ${facts.perimeterKm} km e interessa ${facts.municipalitiesTotal} comuni${names ? `, tra cui ${names}` : ''}.`
    : `The area "${facts.title}" covers ${facts.areaKm2} km² with a perimeter of ${facts.perimeterKm} km and touches ${facts.municipalitiesTotal} municipalities${names ? `, including ${names}` : ''}.`;
  return { text, citations: top.map((item) => item.id) };
}
