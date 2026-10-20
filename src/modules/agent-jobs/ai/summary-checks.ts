/** Shared checks for model-written summaries: cited ids must exist and numbers must be computed facts. */
export interface CitedSummary {
  summary: string;
  citations: string[];
}

function close(value: number, allowed: number): boolean {
  return Math.abs(value - allowed) <= Math.max(0.05, Math.abs(allowed) * 0.01);
}

export function checkCitedSummary(value: unknown, facts: { ids: string[]; numbers: number[]; idPattern: RegExp }): string | null {
  const reply = value as CitedSummary;
  const ids = new Set(facts.ids);
  const unknown = reply.citations.find((id) => !ids.has(id));
  if (unknown) return `citation ${unknown} is not in the evidence`;
  if (ids.size > 0 && reply.citations.length === 0) return 'cite at least one evidence id';
  const text = reply.summary.replace(facts.idPattern, ' ');
  const numbers = [...text.matchAll(/\d+(?:[.,]\d+)?/gu)].map((match) => Number(match[0].replace(',', '.')));
  const invented = numbers.find((number) => !facts.numbers.some((candidate) => close(number, candidate)));
  return invented === undefined ? null : `the number ${invented} is not one of the provided facts`;
}
