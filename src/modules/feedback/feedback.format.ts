import type { FeedbackSource } from './feedback.schema.js';

export interface FeedbackCopy {
  title: string;
  description: string;
}

const TITLE_PREFIX: Record<FeedbackSource, string> = {
  scrivici: '[Feedback]',
  'first-trial': '[Prima prova]',
};

export function githubIssueTitle(title: string, source: FeedbackSource = 'scrivici'): string {
  const prefix = TITLE_PREFIX[source];
  const trimmed = title.trim();
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed.slice(0, 120);
  }
  return `${prefix} ${trimmed}`.slice(0, 120);
}

export function formatFeedbackBody(input: {
  email: string;
  source?: FeedbackSource;
  original: FeedbackCopy;
  optimized: FeedbackCopy;
  githubUrl?: string;
}): string {
  const source = input.source ?? 'scrivici';
  const sections = [
    '## Contatto',
    input.email,
    '',
    `Origine: ${source}`,
    '',
    '## Issue',
    input.optimized.description.trim(),
    '',
    '## Testo originale',
    `**Titolo:** ${input.original.title.trim()}`,
    `**Messaggio:** ${input.original.description.trim()}`,
  ];
  if (input.githubUrl) {
    sections.push('', `GitHub: ${input.githubUrl}`);
  }
  return sections.join('\n');
}
